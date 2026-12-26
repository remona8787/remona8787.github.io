#!/usr/bin/env node
// The static archive pipeline (docs/STATIC_ARCHIVE.md with its v0.18 addendum, operations in docs/PIPELINE.md). Runs on
// GitHub Actions (job "collect" of archive.yml) with the data branch checked out as the data directory:
//
//   sources, Korean first (divisions, Korean class items, Commons Korean searches, Korean Wikipedia, TourAPI), then
//   worldwide (Wikidata classes · Commons categories · Wikipedia media-facade search · web candidates)
//     → classify/type → resolve entities → dedupe/merge → enrich (Wikidata facts) → editorial decisions → kr_region
//     → eligibility → images (lib/image-stage.mjs: Commons and providers, rights, identity, visual and quality,
//       tiers, roles) → contact sheets → link checks → Overpass (optional)
//     → shard → site-data/ (published) admin-data/ review/ state/ (data branch only)
//
// Guarantees:
//  - Polite: one User-Agent with a contact address, maxlag on every MediaWiki call, at most 1 request per second per
//    wiki and for the query service, GDELT 1 per 5 s, Overpass 1 per 10 s; retries with backoff; caches with TTLs and
//    ETags in state/cache/.
//  - Bounded: an overall time budget (25 min by default) split into stage budgets. A stage that runs out stops
//    cleanly; what it did not reach keeps its previous data, so the output is partial but consistent.
//  - Safe: the previous site-data/ is replaced only by a complete, schema-valid dataset (written to a staging
//    directory, then swapped). A failed source never removes what it found before; a big unexplained drop keeps the
//    previous dataset. report.json says what happened.
//
// CLI:  node pipeline/run.mjs --data=<data dir> [--editorial=<dir>] [--budget=<minutes>] [--fixtures] [--now=<iso>]
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, rm, appendFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { defaultSleep, errorText } from '../edge-functions/_shared/archive/http.mjs'
import { createClient, USER_AGENT } from './lib/net.mjs'
import { Cache, HOUR } from './lib/cache.mjs'
import { readJSON, writeJSON, writeFileAtomic, swapDir, listFiles } from './lib/io.mjs'
import { classKey, discoverClasses, addClassCounts, classInstances, countryClassInstances, countryClassInstancesQuery, classMembershipQuery, krLabelScanQuery, searchItems, itemsOfArticles, sparql, qidFromUri, fetchEntities, fetchAux, auxRefs, auxNext, factsOf } from './lib/wikidata.mjs'
import { compileGazetteer, discoverKrDivisions, krRegionOf, koreanPlaceOf, krPlaceFromChain, KR_REGIONS } from './lib/korea.mjs'
import { discoverTourApi, tourObservation } from './lib/tourapi.mjs'
import { discoverCategories, categoryRules, nightParent } from './lib/commons.mjs'
import { discoverWikipedia, acceptEntity, resolveArticleTitles } from './lib/wikipedia.mjs'
import { webRules, collectWeb, mergeCandidates } from './lib/web.mjs'
import { checkCoordinates } from './lib/overpass.mjs'
import { checkLinks } from './lib/links.mjs'
import { loadSeed, seedObservations } from './lib/seed.mjs'
import { loadResearch, applyResearch } from './lib/research.mjs'
import { loadKorean, applyKorean } from './lib/korean.mjs'
import { loadRegistry, registryObservations, buildEvents, divisionOfText, KR_DIVISIONS } from './lib/registry.mjs'
import { routeCap } from './lib/route-cap.mjs'
import { duplicatesOfPublic } from './lib/public-duplicates.mjs'
import { clusterObservations, mergeByNameAndUrl, buildProject, retype, eligibility, newId, neverProject, PROJECT_TYPES } from './lib/entities.mjs'
import { imageStage } from './lib/image-stage.mjs'
import { writeContactSheets, SHEET_ABOUT } from './lib/contact-sheet.mjs'
import { imageAudit, auditSummary } from './lib/image-audit.mjs'
import { imageInventory, inventoryMarkdown } from './lib/image-inventory.mjs'
import { discoverSeoulEvents, linkEvents, eventOut, DATASET as SEOUL_DATASET } from './lib/seoul-events.mjs'
import { recoverPlaces, loadCountryCoder, countryAt, sameNameAs } from './lib/places.mjs'
import { relationsOf } from './lib/relations.mjs'
import T from '../site-public-cleared/archive-taxonomy.js'
import { loadEditorial, compileEditorial, heroAllowSet, applyToProject, finishLog } from './lib/editorial.mjs'
import { readHomePhotos, approvedKeys, fileKey } from '../scripts/home-photos.mjs'
import { publicRecord, buildIndex, buildHome, buildStats, buildManifest, shardCount, shardOf, contentHash, upgradeRecord, withoutCheckDates } from './lib/output.mjs'
import { checkDataset, checkRecord, checkReport, checkQuality, checkCandidates } from './lib/schema.mjs'
import { loadState, saveState, updateFailures, trackProjects, ORIGIN_SOURCE } from './lib/state.mjs'
import { compactTime, uniq, chunk, isQid, stableStringify, sha256, compareStrings, wikidataPage, bareFile, redactKeys } from './lib/util.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PROJECT_ROOT = path.resolve(HERE, '..')
const CATEGORY_ITEM = 'Q4167836'
const iso = (t) => new Date(t).toISOString()
const msg = (e) => redactKeys(String(e?.message || e)).slice(0, 300)
const isBudget = (e) => e?.code === 'budget'

export function loadConfig(overrides = {}) {
  const read = (name) => JSON.parse(readFileSync(path.join(HERE, 'config', name), 'utf8'))
  const pipeline = read('pipeline.json'), classes = read('classes.json'), categories = read('categories.json'), korea = read('korea.json')
  const merge = (a, b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b
    const out = { ...(a || {}) }
    for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && a?.[k] && typeof a[k] === 'object' && !Array.isArray(a[k]) && k !== 'wikis' ? merge(a[k], v) : v
    return out
  }
  return { pipeline: merge(pipeline, overrides.pipeline), classes: merge(classes, overrides.classes), categories: merge(categories, overrides.categories), korea: merge(korea, overrides.korea) }
}

/** Reads the previous published dataset (records by id) from site-data/. */
async function loadPrevious(siteDir) {
  const manifest = await readJSON(path.join(siteDir, 'manifest.json'), null)
  const records = new Map()
  if (manifest?.files?.shards) {
    for (const f of manifest.files.shards) {
      const s = await readJSON(path.join(siteDir, f), null)
      for (const r of s?.projects || []) records.set(r.id, r)
    }
  }
  return { manifest, records }
}

/** A stage timer and status recorder. */
function stages(clock) {
  const out = {}
  return {
    out,
    async run(name, fn) {
      const t = clock()
      out[name] = { status: 'running' }
      try { const r = await fn(); out[name] = { status: out[name].status === 'running' ? 'ok' : out[name].status, duration_ms: clock() - t }; return r } catch (e) {
        out[name] = { status: isBudget(e) ? 'partial' : 'error', duration_ms: clock() - t, error: msg(e) }
        throw e
      }
    },
    mark(name, status) { if (out[name]) out[name].status = status },
  }
}

/**
 * One pipeline run. Every external effect is injectable (fetch, clock, sleep, env), so tests run it over recorded
 * fixtures with a virtual clock.
 * @param {{dataDir: string, editorialDir?: string|null, fetch?: typeof fetch, clock?: () => number, sleep?: (ms: number) => Promise<void>,
 *   env?: Record<string, string|undefined>, overrides?: any, log?: (line: string) => void, seedFile?: string}} o
 */
export async function runPipeline(o) {
  const clock = o.clock ?? Date.now
  const sleep = o.sleep ?? defaultSleep
  const env = o.env ?? process.env
  const say = o.log ?? ((line) => process.stdout.write(line + '\n'))
  const cfg = loadConfig(o.overrides)
  const P = cfg.pipeline
  const catRulesLite = categoryRules(cfg.categories)
  const dataDir = path.resolve(o.dataDir)
  const dirs = { site: path.join(dataDir, 'site-data'), admin: path.join(dataDir, 'admin-data'), review: path.join(dataDir, 'review'), state: path.join(dataDir, 'state') }
  for (const d of Object.values(dirs)) await mkdir(d, { recursive: true })
  const t0 = clock()
  const startedAt = iso(t0)
  const budgetMs = (P.budget_minutes ?? 25) * 60e3
  const runDeadline = t0 + budgetMs
  const shares = P.stage_shares || {}
  let elapsedShare = 0
  const stageDeadline = (name) => { elapsedShare += shares[name] ?? 0; return Math.min(runDeadline, t0 + budgetMs * elapsedShare) }

  const httpLog = []
  const cache = new Cache({ dir: path.join(dirs.state, 'cache'), clock })
  const client = createClient({ fetch: o.fetch ?? globalThis.fetch, clock, sleep, cache, deadline: runDeadline, log: (e) => { if (httpLog.length < 500) httpLog.push({ at: iso(clock()), ...e }) } })
  const st = stages(clock)
  const errors = []
  const err = (stage, e, extra = {}) => { if (errors.length < 400) errors.push({ stage, message: msg(e), ...extra }) }
  const state = await loadState(dirs.state)
  const runNo = (state.runs.runs || 0) + 1
  const prev = await loadPrevious(dirs.site)
  const prevStatus = (() => { try { return JSON.parse(readFileSync(path.join(dirs.site, 'status.json'), 'utf8')) } catch { return null } })()
  const ttl = P.cache_ttl_hours || {}
  const sourceStatus = {}
  const status = (name, s) => { sourceStatus[name] = { ...s, last_success: s.status === 'ok' ? startedAt : state.failures.sources?.[name]?.last_success ?? prev.manifest?.sources?.[name]?.last_success ?? null } }
  say(`[pipeline] run ${runNo} started ${startedAt}, budget ${P.budget_minutes} min, data ${dataDir}`)

  // ---------------------------------------------------------------- editorial + seed
  const loadedEditorial = await loadEditorial(o.editorialDir ?? null)
  // The photos a person approved for the home page (editorial/home-photos.json): they come first in the home picks.
  const homePhotosFile = o.editorialDir ? path.join(o.editorialDir, 'home-photos.json') : null
  const homePhotoRows = homePhotosFile && existsSync(homePhotosFile) ? await readHomePhotos(homePhotosFile) : null
  const homeApproved = new Set(homePhotoRows ? approvedKeys(homePhotoRows) : [])
  // Photos approved for the cards of running events ("where": "now"). Some of those events come from the curated
  // programme, not the registry, so their projects are named here.
  const homeNow = (homePhotoRows?.photos ?? []).filter((x) => x.status === 'approved' && x.where?.includes('now')).map((x) => x.project)
  const ed = compileEditorial(loadedEditorial, { candidates: state.candidates })
  const heroAllow = heroAllowSet(ed)
  const seed = await loadSeed(o.seedFile ?? path.join(PROJECT_ROOT, 'site-public-cleared/assets/seed.js'))
  const today = startedAt.slice(0, 10)
  const observations = seedObservations(seed, { today })
  // The research registry (lib/registry.mjs): editor-researched records with official sources and event editions.
  // The representative works' technical facts, each with its source (editorial/research, lib/research.mjs).
  const research = await loadResearch(o.editorialDir ? path.join(o.editorialDir, 'research') : null)
  // Korean names and introductions for records with a photo (editorial/korean, lib/korean.mjs).
  const korean = await loadKorean(o.editorialDir ? path.join(o.editorialDir, 'korean') : null)
  const registry = await loadRegistry(o.registryDir ?? (o.editorialDir ? path.join(o.editorialDir, 'registry') : null), { types: PROJECT_TYPES })
  const registryObs = registryObservations(registry.records, { now: clock() })
  observations.push(...registryObs)
  status('curated', { status: registry.problems.length ? 'partial' : 'ok', items: observations.length, errors: registry.problems.slice(0, 50).map((x) => ({ stage: 'registry', file: x.file, id: x.id, message: x.problems.join('; ') })) })
  observations.push(...ed.created)
  if (ed.created.length) status('editorial', { status: 'ok', items: ed.created.length, errors: [] })

  // ---------------------------------------------------------------- sources (concurrent: different hosts)
  // Korea first: the Korean sources start first on every shared host (the per-host queues keep call order) and run
  // until the stage deadline; the foreign sources use a view of the client that stops korea.foreign_reserve_share of
  // the stage earlier, so the time budget never cuts Korean sources before foreign ones.
  client.setDeadline(stageDeadline('sources'))
  const KC = cfg.korea, gaz = compileGazetteer(KC), KO = P.korea || {}
  const sourcesMs = budgetMs * (shares.sources ?? 0.42)
  const foreign = client.view(() => client.deadline - sourcesMs * (KO.foreign_reserve_share ?? 0.2))
  // Country borders (bundled; null when the package is missing): coordinates → country (lib/places.mjs).
  const cc = await loadCountryCoder()
  let classReview = null, categories = null, wikiHits = [], webOut = null, krDiv = null, krInst = null, tourOut = null, seoulOut = null
  // Korea: items found by a Wikidata full-text search among Korean items, and the probes (known Korean articles).
  let krSearch = { byQid: new Map(), terms: {}, errors: [] }, krProbes = null
  const S = P.sources || {}
  const koreaOn = S.korea?.enabled !== false
  await st.run('sources', async () => {
    const wikidataTask = (async () => {
      if (S.wikidata?.enabled === false) { status('wikidata', { status: 'disabled', items: 0, errors: [] }); return }
      const t = clock(), e = []
      try {
        // Live labels of every class, blocklist item, property and the country item (one or two requests).
        classReview = await discoverClasses(client, cfg.classes, { cache, ttlHours: ttl.class_counts ?? 24, labelTtlHours: ttl.labels ?? 168, counts: false, extraItems: [{ qid: KC.country.qid, label: KC.country.label, purpose: 'korea_country' }] })
        e.push(...classReview.errors)
        const props = new Map(classReview.properties.map((x) => [x.pid, x.ok]))
        const countryOk = classReview.items.find((x) => x.qid === KC.country.qid)?.ok === true
        // Korea: the first-level divisions (kr_region), then the items of the usable classes located in Korea.
        if (koreaOn && countryOk) {
          krDiv = await discoverKrDivisions(client, KC, { cache, ttlHours: ttl.kr_divisions ?? 168, gaz, properties: props })
          e.push(...krDiv.errors)
          if (props.get('P17') !== false) {
            krInst = await countryClassInstances(client, classReview.classes, KC.country.qid, { cache, ttlHours: ttl.sparql ?? 24, limit: KO.class_instance_limit ?? 2000 })
            e.push(...krInst.errors)
            // Korean festivals, venues and works are rarely instances of the light-work classes: a full-text search of
            // named things among Korean items (labels, descriptions, aliases) finds them; the entity rules decide later.
            for (const term of KC.search_terms || []) {
              try {
                const qs = await searchItems(client, term, { country: KC.country.qid, limit: KO.search_limit ?? 50, max: KO.search_max ?? 200, cache, ttlHours: ttl.wikidata_search ?? 72 })
                krSearch.terms[term] = qs.length
                for (const q of qs) krSearch.byQid.set(q, [...(krSearch.byQid.get(q) || []), term])
              } catch (x) { if (isBudget(x)) throw x; krSearch.errors.push({ stage: 'korea_search', term, message: msg(x) }) }
            }
            // Korean compounds: the Korean labels that contain a term (one SPARQL scan for all of them).
            const scanTerms = (KC.label_scan_terms || []).filter((t) => /\p{Script=Hangul}/u.test(t))
            if (scanTerms.length) {
              try {
                const scanKey = 'kr-label-scan:' + scanTerms.join('|')
                // A failed scan answers with its last answer (stale-on-error): on 2026-12-08 a timeout took the
                // label:빛초롱 term away and the Seoul Lantern Festival was published as a media facade. The error stays
                // recorded (the source is partial); the time budget is never caught.
                let stale = false
                const rows = await sparql(client, krLabelScanQuery(scanTerms, KC.country.qid, KC.label_scan_limit ?? 500), { stage: 'korea', cache: { ns: 'sparql', key: scanKey, ttlMs: (ttl.sparql ?? 24) * 3600e3 } }).catch((x) => {
                  const old = isBudget(x) ? undefined : cache.any('sparql', scanKey)?.results?.bindings
                  if (!Array.isArray(old)) throw x
                  stale = true
                  krSearch.errors.push({ stage: 'korea_label_scan', message: msg(x), stale: true })
                  return old
                })
                const limit = KC.label_scan_limit ?? 500, byTerm = Object.fromEntries(scanTerms.map((t) => [t, 0]))
                let n = 0
                for (const r of rows) {
                  const q = qidFromUri(r.item?.value), label = r.label?.value || ''
                  if (!q) continue
                  const hit = scanTerms.filter((t) => label.includes(t))
                  for (const t of hit) byTerm[t]++
                  if (!krSearch.byQid.has(q)) n++
                  krSearch.byQid.set(q, uniq([...(krSearch.byQid.get(q) || []), ...hit.map((t) => 'label:' + t)]))
                }
                krSearch.label_scan = { rows: rows.length, new_items: n, limit, truncated: rows.length >= limit, by_term: byTerm, ...(stale ? { stale: true } : {}) }
              } catch (x) { if (isBudget(x)) throw x; krSearch.errors.push({ stage: 'korea_label_scan', message: msg(x) }) }
            }
            e.push(...krSearch.errors)
          }
          // Probes: known Korean articles, their items, and which configured classes they belong to (review/korea.json).
          if ((KC.probes || []).length) {
            try {
              const found = await itemsOfArticles(client, 'kowiki', KC.probes, { cache, ttlHours: ttl.sparql ?? 24 })
              // A missing title: the existing article under the same name written differently, found by a search.
              const missing = KC.probes.filter((t) => !found.get(t))
              const resolved = missing.length ? await resolveArticleTitles(client, 'ko', missing, { cache, ttlHours: ttl.wiki_search ?? 72 }) : new Map()
              const again = [...resolved.values()].filter(Boolean)
              const more = again.length ? await itemsOfArticles(client, 'kowiki', again, { cache, ttlHours: ttl.sparql ?? 24 }) : new Map()
              for (const [t, r] of resolved) if (r && more.get(r)) found.set(t, { ...more.get(r), resolved_title: r })
              const qids = [...found.values()].filter(Boolean).map((x) => x.qid)
              const usable = uniq(classReview.classes.filter((c) => (c.publish_korea || c.publish) && (!c.route || c.route === 'class')).map((c) => c.qid))
              const member = new Map()
              if (qids.length && usable.length) for (const r of await sparql(client, classMembershipQuery(qids, usable), { stage: 'korea', cache: { ns: 'sparql', key: 'membership:' + qids.join(','), ttlMs: (ttl.sparql ?? 24) * 3600e3 } })) { const i = qidFromUri(r.item?.value), c = qidFromUri(r.class?.value); if (i && c) member.set(i, [...(member.get(i) || []), c]) }
              krProbes = KC.probes.map((title) => { const x = found.get(title); return x ? { title, ...x, located_kr: x.p17.includes(KC.country.qid) || x.p131.length > 0, configured_classes: member.get(x.qid) || [] } : { title, qid: null, missing: true } })
            } catch (x) { if (isBudget(x)) throw x; e.push({ stage: 'korea_probes', message: msg(x) }) }
          }
        } else if (koreaOn) e.push({ stage: 'korea', message: `country item ${KC.country.qid} not confirmed this run (live label differs or was not read)` })
        // Discovery counts and the worldwide instances (foreign: stops first when time runs short).
        // Out of time on the counts: the instances still come, from their last answers (classInstances staleOnly).
        let countsOutOfTime = false
        try { await addClassCounts(foreign, classReview.classes, { ttlHours: ttl.class_counts ?? 24, errors: e }) } catch (x) { if (!isBudget(x)) throw x; countsOutOfTime = true; e.push({ stage: 'discovery', message: msg(x) }) }
        const inst = await classInstances(foreign, classReview.classes, { cache, ttlHours: ttl.sparql ?? 24, staleOnly: countsOutOfTime })
        e.push(...inst.errors)
        classReview.instances = inst
        const n = new Set([...inst.byQid.keys(), ...(krInst?.byQid.keys() || [])]).size
        status('wikidata', { status: e.length ? (n ? 'partial' : 'error') : 'ok', items: n, korea_items: krInst?.byQid.size ?? 0, korea_search_items: krSearch.byQid.size, stale_classes: inst.stale, errors: e, duration_ms: clock() - t })
      } catch (x) {
        err('wikidata', x)
        const n = (classReview?.instances?.byQid.size ?? 0) + (krInst?.byQid.size ?? 0)
        status('wikidata', { status: isBudget(x) && n ? 'partial' : 'error', items: n, korea_items: krInst?.byQid.size ?? 0, errors: [...e, { message: msg(x) }], duration_ms: clock() - t })
      }
    })()
    const commonsTask = (async () => {
      if (S.commons?.enabled === false) { status('commons', { status: 'disabled', items: 0, errors: [] }); return }
      const t = clock()
      try {
        categories = await discoverCategories(client, cfg.categories, { cache, ttlHours: ttl.commons_category ?? 72, classQids: (cfg.classes.classes || []).map((c) => c.qid), foreign, korea: koreaOn })
        const n = [...categories.categories.values()].filter((c) => c.decision === 'candidate').length
        status('commons', { status: categories.partial ? 'partial' : categories.errors.length ? (n ? 'partial' : 'error') : 'ok', items: n, korea_items: [...categories.categories.values()].filter((c) => c.decision === 'candidate' && c.korea).length, errors: categories.errors, warnings: categories.warnings, duration_ms: clock() - t })
      } catch (x) { err('commons', x); status('commons', { status: 'error', items: 0, errors: [{ message: msg(x) }], duration_ms: clock() - t }) }
    })()
    const wikipediaTask = (async () => {
      if (S.wikipedia?.enabled === false) { status('wikipedia', { status: 'disabled', items: 0, errors: [] }); return }
      const t = clock()
      // One sequence per wiki (1 request per second each), the wikis in parallel; Korean Wikipedia (the wide Korean
      // term list) on the Korean deadline, the others on the foreign one.
      const runs = await Promise.all(Object.entries(P.wikipedia?.wikis || {}).map(([lang, terms]) =>
        discoverWikipedia(lang === 'ko' ? client : foreign, { ...P.wikipedia, wikis: { [lang]: terms } }, { cache }).catch((x) => ({ hits: [], errors: [{ stage: 'wikipedia', wiki: lang, message: msg(x) }], partial: isBudget(x) }))))
      wikiHits = runs.flatMap((r) => r.hits)
      const e = runs.flatMap((r) => r.errors), partial = runs.some((r) => r.partial)
      status('wikipedia', { status: partial ? 'partial' : e.length ? (wikiHits.length ? 'partial' : 'error') : 'ok', items: wikiHits.length, korea_items: wikiHits.filter((h) => h.lang === 'ko').length, errors: e, duration_ms: clock() - t })
    })()
    const tourTask = (async () => {
      if (!koreaOn || S.tourapi?.enabled === false) { status('tourapi', { status: 'disabled', items: 0, errors: [] }); return }
      const key = env.TOURAPI_SERVICE_KEY
      if (!key) { status('tourapi', { status: 'skipped', items: 0, errors: [], reason: 'TOURAPI_SERVICE_KEY not set' }); return }
      const t = clock()
      try {
        tourOut = await discoverTourApi(client, P.tourapi || {}, { key, cache, ttlHours: ttl.tourapi ?? 72, termRules: P.wikipedia?.term_rules || {}, today })
        status('tourapi', { status: tourOut.partial ? 'partial' : tourOut.errors.length ? (tourOut.items.length ? 'partial' : 'error') : 'ok', items: tourOut.accepted.length, seen: tourOut.items.length, errors: tourOut.errors.slice(0, 50), duration_ms: clock() - t })
      } catch (x) { err('tourapi', x); status('tourapi', { status: isBudget(x) ? 'partial' : 'error', items: 0, errors: [{ message: msg(x) }], duration_ms: clock() - t }) }
    })()
    const webTask = (async () => {
      if (S.web?.enabled === false) { status('web', { status: 'disabled', items: 0, errors: [] }); return }
      const t = clock()
      try {
        const all = S.web?.rules || webRules({ gdelt: S.web?.gdelt !== false, rss: S.web?.rss !== false, getEnv: (k) => env[k] })
        // GDELT answers 429 after one or two queries in a row (11-10, 11-11: 10 of 11 refused, then the host paused).
        // A few GDELT queries per run, rotated by run number, so every language comes up within a day or two (v0.26).
        const gdelt = all.filter((r) => r.kind === 'gdelt').sort((a, b) => compareStrings(a.name, b.name))
        const perRun = Math.max(1, S.web?.gdelt_per_run ?? 2)
        const pick = new Set(gdelt.length <= perRun ? gdelt : Array.from({ length: perRun }, (_, i) => gdelt[(runNo * perRun + i) % gdelt.length]))
        const rules = all.filter((r) => r.kind !== 'gdelt' || pick.has(r))
        const rotated = gdelt.filter((r) => !pick.has(r)).map((r) => ({ key: `${r.kind}:${r.name}`, status: 'skipped', reason: 'rotation' }))
        const known = observations.filter((x) => x.origin === 'curated').map((x) => ({ id: x.curated_id, names: [x.name?.ko, x.name?.en].filter(Boolean), wikidata_qid: x.qid }))
        for (const r of prev.records.values()) known.push({ id: r.id, names: [r.name_ko, r.name_en, r.name_original].filter(Boolean), wikidata_qid: r.wikidata })
        webOut = await collectWeb({ client: foreign, rules, ruleState: state.webRules, projects: known, getEnv: (k) => env[k], deadline: foreign.deadline })
        webOut.results.push(...rotated)
        const ok = webOut.results.filter((r) => r.status === 'success' || r.status === 'partial').length
        const failed = webOut.results.filter((r) => r.status === 'error').length
        status('web', { status: failed && !ok ? 'error' : failed || webOut.results.some((r) => r.reason === 'time_budget') ? 'partial' : 'ok', items: webOut.items.length, errors: webOut.errors.slice(0, 50), rules: webOut.results, duration_ms: clock() - t })
      } catch (x) { err('web', x); status('web', { status: 'error', items: 0, errors: [{ message: msg(x) }], duration_ms: clock() - t }) }
    })()
    // Seoul cultural events (lib/seoul-events.mjs): with SEOUL_OPEN_DATA_KEY the whole list; without it one probe with
    // the sample key (reachability and field names only, never published).
    const seoulTask = (async () => {
      if (!koreaOn || S.seoul_events?.enabled === false) { status('seoul_events', { status: 'disabled', items: 0, errors: [] }); return }
      const key = env.SEOUL_OPEN_DATA_KEY || null
      const t = clock()
      try {
        seoulOut = await discoverSeoulEvents(client, P.seoul_events || {}, { key, cache, ttlHours: ttl.seoul_events ?? 20, today })
        status('seoul_events', { status: seoulOut.status, items: seoulOut.relevant.length, received: seoulOut.received, requested: seoulOut.requested, errors: seoulOut.errors.slice(0, 20), ...(key ? {} : { reason: 'SEOUL_OPEN_DATA_KEY not set; sample probe ' + (seoulOut.probe_result?.code || (seoulOut.errors.length ? 'failed' : 'not run')) }), duration_ms: clock() - t })
      } catch (x) { err('seoul_events', x); status('seoul_events', { status: isBudget(x) ? 'partial' : 'error', items: 0, errors: [{ message: msg(x) }], duration_ms: clock() - t }) }
    })()
    await Promise.all([wikidataTask, commonsTask, wikipediaTask, tourTask, webTask, seoulTask])
  })
  say(`[pipeline] sources: ${Object.entries(sourceStatus).map(([k, v]) => `${k}=${v.status}(${v.items})`).join(' ')}`)

  // Observations from the sources (Korean ones first: they are enriched first).
  // Keyed by classKey: the QID, plus ":route" for an entry found by material, genre or movement (v0.26).
  const classByQid = new Map((classReview?.classes || []).map((c) => [c.key || c.qid, c]))
  const classCfg = new Map((cfg.classes.classes || []).map((c) => [classKey(c), c]))
  // Light-work classes: an item of one of them is the work itself (entities.mjs item_is_work). Route entries
  // (materials such as LEDs, a genre) are not classes of the item.
  const workClasses = new Set((cfg.classes.classes || []).filter((c) => !c.route || c.route === 'class').map((c) => c.qid))
  const classObservation = (qid, classQids, korea) => ({
    origin: 'wikidata_class', qid, korea,
    class_types: classQids.map((c) => ({ qid: c, project_type: classByQid.get(c)?.project_type, publish: !!(korea ? classByQid.get(c)?.publish_korea : classByQid.get(c)?.publish), low_confidence: !!classCfg.get(c)?.low_confidence, require_coordinates: !!classCfg.get(c)?.require_coordinates })),
    sources: [], evidence: [{ kind: 'wikidata_class', classes: classQids, ...(korea ? { country: KC.country.qid } : {}) }],
  })
  for (const [qid, classQids] of krInst?.byQid || []) observations.push(classObservation(qid, classQids, true))
  // Wikidata full-text search hits among Korean items: accepted after enrichment by the entity rules, a Korean
  // location and a place, event or work class (like the Korean Wikipedia hits).
  const krTermRules = P.wikipedia?.term_rules || {}
  const termType = (terms) => terms.map((t) => krTermRules[t.replace(/^label:/, '')]?.type).find(Boolean)
  for (const [qid, terms] of krSearch.byQid) if (!krInst?.byQid.has(qid)) observations.push({ origin: 'wikidata_search', qid, korea: true, sources: [], evidence: [{ kind: 'wikidata_search', terms, accepted: false, ...(termType(terms) ? { type: termType(terms) } : {}) }] })
  for (const [qid, classQids] of classReview?.instances?.byQid || []) observations.push(classObservation(qid, classQids, false))
  for (const t of tourOut?.accepted || []) observations.push(tourObservation(t))
  const evidenceCats = []
  for (const c of categories?.categories?.values() || []) {
    if (c.decision === 'evidence') evidenceCats.push(c)
    if (c.decision !== 'candidate') continue
    observations.push({
      origin: 'commons', category: c.title, qid: c.qid, lat: c.lat, lng: c.lng, place_hint: c.place_hint, project_type: c.project_type, korea: !!c.korea, via_file: c.via_file || null,
      // Found through a Korean root's photo: the category is the canvas (the gate, the square), not the light work.
      canvas: c.reason === 'category_of_a_korean_root_photo',
      parts: c.parts || [], editions: c.editions || [], night_subcats: [],
      sources: [], evidence: [{ kind: 'commons_category', title: c.title, root: c.root, reason: c.reason, via_file: c.via_file || null }],
    })
  }
  const accept = Number(P.wikipedia?.accept_score ?? 50)
  const configuredClassQids = new Set((cfg.classes.classes || []).map((c) => c.qid))
  // Wikipedia hits: a broad term (config wikipedia.term_rules) needs a higher score; the term names the type.
  const termRules = P.wikipedia?.term_rules || {}
  for (const h of wikiHits) {
    const rule = termRules[h.term] || {}
    h.min_score = rule.min_score ?? accept
    if (h.score < h.min_score || !h.qid || configuredClassQids.has(h.qid)) continue
    observations.push({ origin: 'wikipedia', qid: h.qid, korea: h.lang === 'ko', sources: [], evidence: [{ kind: 'wikipedia', lang: h.lang, title: h.title, url: h.url, term: h.term, score: h.score, reasons: h.reasons, accepted: false, ...(rule.type ? { type: rule.type } : {}) }] })
  }
  // Classes answered from their last answer (classInstances, v0.26.8) give their classes back to items another route
  // found this run, so the type and the year fields read from them stay; they never make an item seen on their own
  // (an item no route found is carried over unchanged, as when Wikidata does not answer at all).
  const seenQids = new Set(observations.map((o) => o.qid).filter(Boolean))
  for (const [qid, classQids] of classReview?.instances?.staleByQid || []) if (seenQids.has(qid)) observations.push(classObservation(qid, classQids, false))

  // ---------------------------------------------------------------- enrichment
  client.setDeadline(stageDeadline('enrich'))
  const facts = new Map(), entityP31 = new Map(), wikiDecisions = []
  let auxMap = new Map()
  const badProps = new Set((classReview?.properties || []).filter((p) => p.ok === false).map((p) => p.pid))
  const liveOk = (b) => b.verified || (classReview?.blocklist || []).find((x) => x.qid === b.qid)?.label_matches
  const blockActive = new Set((cfg.classes.blocklist || []).filter((b) => !b.subclasses && liveOk(b)).map((b) => b.qid))
  // Never a project with their subclasses (P31/P279*): administrative territorial entities, settlements, edit-a-thons…
  // Used only while the live label matches (an unverified QID never blocks on its own).
  const neverBlocks = (cfg.classes.blocklist || []).filter((b) => b.subclasses && liveOk(b))
  const neverMember = new Map(), neverErrors = []
  // Whether enrichment read the facts and the never-a-project classes to the end (a failed batch that its stale cache
  // stands in for still counts). A run where it did not keeps the previous dataset (see the output).
  let enrichFinished = false
  await st.run('enrich', async () => {
    const t = clock(), e = []
    const props = Object.keys(cfg.classes.properties || {}).filter((k) => /^P\d+$/.test(k) && !badProps.has(k))
    // Korea first: items from the Korean sources and the curated places are read before the others.
    const priority = new Set(observations.filter((x) => x.korea || x.origin === 'curated' || x.origin === 'tourapi').map((x) => x.qid).filter(isQid))
    const opts = { cache, ttlHours: ttl.entities ?? 72, properties: props, languages: P.label_languages || ['ko', 'en'], wikis: P.sitelink_wikis || ['kowiki', 'enwiki'], priority }
    try {
      let { entities, redirects, errors: e1 } = await fetchEntities(client, uniq(observations.map((x) => x.qid).filter(isQid)), opts)
      e.push(...e1)
      for (const x of observations) if (x.qid && redirects.has(x.qid)) x.qid = redirects.get(x.qid)
      // A Commons category's item may be the category item: follow its main topic (P301).
      const topics = new Map()
      for (const [q, ent] of entities) if ((ent.claims.P31 || []).some((v) => v.item === CATEGORY_ITEM)) topics.set(q, (ent.claims.P301 || [])[0]?.item || null)
      if (topics.size) {
        const more = await fetchEntities(client, [...topics.values()].filter(isQid), opts)
        e.push(...more.errors)
        for (const [q, ent] of more.entities) entities.set(q, ent)
        for (const x of observations) if (x.qid && topics.has(x.qid)) { x.category_item = x.qid; x.qid = topics.get(x.qid) ? (more.redirects.get(topics.get(x.qid)) || topics.get(x.qid)) : null }
      }
      // Aux rounds: countries (ISO codes), administrative areas up to the city, class labels, people.
      const krEntities = [...entities.values()].filter((ent) => priority.has(ent.id) || (ent.claims.P17 || []).some((v) => v.item === KC.country.qid))
      const auxPriority = new Set(auxRefs(krEntities))
      const aux = await fetchAux(client, auxRefs(entities.values()), { cache, ttlHours: ttl.entities_aux ?? 720, priority: auxPriority })
      e.push(...aux.errors)
      auxMap = aux.aux
      for (let round = 0; round < 3; round++) {
        const next = auxNext(auxMap, [...auxMap.keys()])
        if (!next.length) break
        const r = await fetchAux(client, next, { cache, ttlHours: ttl.entities_aux ?? 720, priority: new Set(auxNext(auxMap, [...auxPriority])) })
        e.push(...r.errors)
        for (const [k, v] of r.aux) auxMap.set(k, v)
      }
      const cityPattern = new RegExp(P.entity_rules?.city_class_pattern || '\\bcity\\b', 'i')
      const notCityPattern = P.entity_rules?.not_city_class_pattern ? new RegExp(P.entity_rules.not_city_class_pattern, 'i') : undefined
      for (const [q, ent] of entities) {
        facts.set(q, factsOf(ent, auxMap, { cityPattern, notCityPattern, originalLanguageByCountry: P.original_language_by_country || {}, labelLanguages: P.label_languages, countryAt: (lat, lng) => countryAt(cc, lat, lng) }))
        entityP31.set(q, (ent.claims.P31 || []).map((v) => v.item).filter(Boolean))
      }
      // Which items reach a never-a-project class through P31/P279* (one query per 100 items, cached).
      if (neverBlocks.length) {
        const classes = neverBlocks.map((b) => b.qid).sort()
        for (const group of chunk([...entities.keys()].sort(), 100)) {
          try {
            const rows = await sparql(client, classMembershipQuery(group, classes), { stage: 'enrich', cache: { ns: 'sparql', key: 'never-project:' + sha256(group.join(',') + '|' + classes.join(',')).slice(0, 24), ttlMs: (ttl.sparql ?? 24) * 3600e3 } })
            for (const r of rows) { const i = qidFromUri(r.item?.value), c = qidFromUri(r.class?.value); if (i && c) neverMember.set(i, uniq([...(neverMember.get(i) || []), c])) }
          } catch (x) { if (isBudget(x)) throw x; neverErrors.push({ stage: 'never_project_classes', message: msg(x) }) }
        }
        e.push(...neverErrors)
      }
      status('enrich', { status: e.length ? 'partial' : 'ok', items: facts.size, errors: e.slice(0, 50), duration_ms: clock() - t })
      enrichFinished = true
    } catch (x) {
      err('enrich', x)
      status('enrich', { status: isBudget(x) ? 'partial' : 'error', items: facts.size, errors: [...e.slice(0, 50), { message: msg(x) }], duration_ms: clock() - t })
    }
  })

  // Wikipedia hits: accepted only for a building/structure/place item (not a person, company, product, technology,
  // area or class), with the score already above the threshold.
  const rules = P.entity_rules || {}
  for (const x of observations.filter((y) => y.origin === 'wikipedia')) {
    const ev = x.evidence[0]
    const f = x.qid ? facts.get(x.qid) : null
    const a = f ? acceptEntity(f, rules) : { ok: false, reasons: ['no_wikidata_facts'] }
    ev.accepted = a.ok
    ev.entity_reasons = a.reasons
    if (a.ok && f.p31_labels.some((l) => /\b(festival|event|show)\b/i.test(l))) ev.type = 'festival_program'
    else if (a.ok && f.p31_labels.some((l) => /\b(museum|gallery|exhibition|art centre|art center)\b/i.test(l)) && (ev.type ?? 'media_facade') === 'media_facade' && !/파사드|facade|façade|fassade/i.test(ev.term)) ev.type = 'media_architecture'
    wikiDecisions.push({ qid: x.qid, url: ev.url, lang: ev.lang, term: ev.term, score: ev.score, reasons: ev.reasons, accepted: a.ok, entity_reasons: a.reasons, p31_labels: f?.p31_labels || [] })
  }
  // Korean hits (Korean Wikipedia, Wikidata search) describe Korean projects: the item must be located in Korea (P17,
  // or the P131/P276 chain) and be a place, venue, event or work (a place class), never a concept or an organisation.
  // A hit of the label scan alone matched part of a name: "빛축제" is also inside 송도달빛축제공원역, a metro station
  // named after a park. Such an item must itself be a festival, event, work or venue (entity_rules
  // work_or_event_class_pattern), not any place.
  const krSearchDecisions = []
  const workOrEventKr = rules.work_or_event_class_pattern ? new RegExp(rules.work_or_event_class_pattern, 'i') : null
  for (const x of observations.filter((y) => y.origin === 'wikidata_search')) {
    const ev = x.evidence[0]
    const f = facts.get(x.qid)
    const a = f ? acceptEntity(f, rules) : { ok: false, reasons: ['no_wikidata_facts'] }
    const reasons = [...a.reasons]
    if (f && f.country_iso2 !== 'KR') reasons.push('not_in_korea')
    if (f && !a.place_class) reasons.push('no_place_event_or_work_class')
    const labelOnly = ev.terms.length > 0 && ev.terms.every((t) => String(t).startsWith('label:'))
    if (f && labelOnly && workOrEventKr && !(f.p31_labels || []).some((l) => workOrEventKr.test(l))) reasons.push('label_match_not_work_or_event')
    ev.accepted = reasons.length === 0
    ev.entity_reasons = reasons
    // As for Wikipedia hits: an item that is itself a festival, event or show is a festival program, whatever term
    // found it (no typed term made it a media facade, the default of projectType).
    if (ev.accepted && !ev.type && f.p31_labels.some((l) => /\b(festival|event|show)\b/i.test(l))) ev.type = 'festival_program'
    krSearchDecisions.push({ qid: x.qid, name: f?.name_ko || f?.name_en || null, terms: ev.terms, accepted: ev.accepted, reasons, p31_labels: f?.p31_labels || [] })
  }
  for (const x of observations.filter((y) => y.origin === 'wikipedia' && y.evidence[0].lang === 'ko' && y.evidence[0].accepted)) {
    const ev = x.evidence[0], f = facts.get(x.qid), a = acceptEntity(f, rules)
    const more = [...(f.country_iso2 !== 'KR' ? ['not_in_korea'] : []), ...(!a.place_class ? ['no_place_event_or_work_class'] : [])]
    if (more.length) { ev.accepted = false; ev.entity_reasons = [...(ev.entity_reasons || []), ...more]; const d = wikiDecisions.find((w) => w.qid === x.qid && w.lang === 'ko' && w.url === ev.url); if (d) { d.accepted = false; d.entity_reasons = ev.entity_reasons } }
  }
  const kept = observations.filter((x) => (x.origin !== 'wikipedia' && x.origin !== 'wikidata_search') || x.evidence[0].accepted)
  // Class instances: typing by the item's own P31, blocklist and exclusion rules.
  const exclude = rules.exclude_class_pattern ? new RegExp(rules.exclude_class_pattern, 'i') : null
  for (const x of kept) for (const c of x.class_types || []) c.direct = (entityP31.get(x.qid) || []).includes(c.qid)

  // ---------------------------------------------------------------- entity resolution and dedupe
  let projects = [], clusters = null, merges = [], idAliases = new Map()
  await st.run('resolve', async () => {
    clusters = clusterObservations(kept, facts)
    const build = () => {
      const out = []
      for (const [root, keys] of clusters.groups()) {
        const obs = keys.filter((k) => k.startsWith('obs:')).map((k) => kept[Number(k.slice(4))])
        if (!obs.length) continue
        const qids = [...(clusters.qids.get(root) || [])].sort()
        const intoQid = obs.find((x) => x.merge_into_qid)?.merge_into_qid
        const curatedQid = obs.find((x) => x.origin === 'curated' && x.qid)?.qid
        const primary = curatedQid || (intoQid && qids.includes(intoQid) ? intoQid : null) || qids.find((q) => facts.has(q)) || qids[0] || null
        const p = buildProject(obs, primary ? facts.get(primary) || null : null, { year: Number(today.slice(0, 4)), today, workClasses })
        if (primary && !p.qid) p.qid = primary
        for (const q of qids) if (q !== primary && !p.sources.some((s) => s.url === wikidataPage(q))) p.sources.push({ id: 'wikidata:' + q, kind: 'wikidata', title: `Wikidata ${q}`, url: wikidataPage(q), publisher: 'Wikidata' })
        p.all_qids = qids
        p._root = root
        p.id = newId(p)
        out.push(p)
      }
      return out
    }
    let first = build()
    merges = mergeByNameAndUrl(clusters, first)
    // Editorial merges: forced unions; the kept record is the "into" project.
    const rootOf = new Map()
    for (const p of first) for (const id of [p.id, p.qid, p.curated_id, ...(p.all_qids || [])].filter(Boolean)) rootOf.set(id, p._root)
    for (const m of ed.merges) {
      const a = rootOf.get(m.from), b = rootOf.get(m.into)
      if (!a || !b) { m.entry.status = 'target_not_found'; continue }
      clusters.union(a, b, 'editorial_merge', { force: true, detail: { from: m.from, into: m.into } })
      const into = first.find((p) => p._root === b)
      if (into?.qid) kept.forEach((x, i) => { if (clusters.find('obs:' + String(i).padStart(6, '0')) === clusters.find(b)) x.merge_into_qid = into.qid })
      m.entry.status = 'applied'; m.entry.project = m.into
      idAliases.set(m.from, m.into)
    }
    projects = build()
    // Ids that changed because records merged (old id → new id): the tracker keeps first_seen.
    const finalByRoot = new Map(projects.map((p) => [clusters.find(p._root), p]))
    for (const p of first) { const f = finalByRoot.get(clusters.find(p._root)); if (f && f.id !== p.id) idAliases.set(p.id, f.id) }
    for (const p of projects) p.merged_ids = [...idAliases].filter(([, to]) => to === p.id).map(([from]) => from)
  })

  // ---------------------------------------------------------------- editorial, blocklist, eligibility
  const excluded = [], published = []
  const krDecisions = []
  const krArgs = (p) => ({ facts: p.qid ? facts.get(p.qid) : null, auxMap, confirmed: krDiv?.confirmed || new Map(), gaz, cfg: KC })
  // Pass 1: editorial decisions, blocklists and the class rules.
  const neverDecisions = []
  const workOrEvent = rules.work_or_event_class_pattern ? new RegExp(rules.work_or_event_class_pattern, 'i') : null
  for (const p of projects) {
    applyToProject(ed, p)
    // An edited type: the kind, years and status follow it (entities.mjs retype).
    if (p.type_source === 'editorial') retype(p)
    applyResearch(research, p)
    applyKorean(korean, p)
    const p31 = uniq((p.all_qids || [p.qid]).flatMap((q) => entityP31.get(q) || []))
    const blocked = p31.filter((q) => blockActive.has(q))
    if (exclude && !p.curated_id) for (const l of p.p31_labels || []) if (exclude.test(l) && !(p.origins.includes('wikidata_class') && p.class_publish)) blocked.push('class_label:' + l)
    if (p.qid && entityP31.get(p.qid)?.includes(CATEGORY_ITEM)) blocked.push('category_item_without_topic')
    // Never a project (whatever led to it): a settlement or administrative area, a Wikimedia event, a date category.
    if (!p.curated_id) {
      const never = neverProject(p, { p31, member: uniq((p.all_qids || [p.qid]).flatMap((q) => neverMember.get(q) || [])), blocks: neverBlocks, workClasses, workPattern: workOrEvent })
      if (never.length) { blocked.push(...never); neverDecisions.push({ id: p.id, qid: p.qid || null, name: p.name_en || p.name_ko || p.name_original, commons_category: p.commons_category || null, origins: p.origins, blocked_by: never }) }
    }
    p.blocked_by = uniq(blocked)
    const ct = (p.evidence || []).filter((e) => e.kind === 'wikidata_class')
    p.require_coordinates = ct.length > 0 && !p.origins.some((x) => x !== 'wikidata_class') && kept.filter((x) => x.qid === p.qid).flatMap((x) => x.class_types || []).filter((c) => c.publish).every((c) => c.require_coordinates)
  }
  // Places (lib/places.mjs): a project whose only failures are a missing country or location gets them from evidence
  // (parent categories, their items, file geotags; never a guess), and a Korean Commons project without a region gets
  // the names of its parent categories for the gazetteer.
  const RECOVERABLE = new Set(['no_country', 'no_coordinates_or_city'])
  const recoverable = projects.filter((p) => { const r = eligibility(p).reasons; return r.length > 0 && r.every((x) => RECOVERABLE.has(x)) })
  const regionless = projects.filter((p) => p.country_iso2 === 'KR' && p.commons_category && !krRegionOf(p, krArgs(p)).region)
  let placeOut = { decisions: [], stats: {} }
  client.setDeadline(stageDeadline('places'))
  await st.run('places', async () => {
    placeOut = await recoverPlaces(client, recoverable, { cache, cfg: P.places || {}, ttl, cc, auxMap, facts, gaz, regionOf: (iso) => T.regionOf(iso), err, regionProjects: regionless, known: projects.filter((p) => p.country_iso2 && !recoverable.includes(p)) })
    if (placeOut.stats.partial) st.mark('places', 'partial')
  })
  // Pass 2: Korean regions and 시·군·구, eligibility.
  // v0.26.2: a registry record attached to a project (attach_to, confidence A or B) also names the project's division,
  // from the official page it cites (진주남강유등축제: 진주시, 경상남도), when nothing more specific gives one.
  const attachDivision = new Map(registry.records.filter((r) => r.attach_to && r.kr_division && ['A', 'B'].includes(r.confidence)).map((r) => [r.attach_to, r.kr_division]))
  for (const p of projects) {
    // kr_region (lib/korea.mjs): every rule's outcome is logged in review/korea.json.
    const kr = p.kr_region_registry ? { region: p.kr_region_registry, rule: 'curated_registry' } : krRegionOf(p, krArgs(p))
    p.kr_region = kr.region
    // The first-level division (17, lib/registry.mjs KR_DIVISIONS): the registry's, else the first word of the address
    // or of the city; a region of one division (Seoul, Jeju) gives it. Never guessed from a district name alone.
    if (p.country_iso2 === 'KR') {
      const one = KR_DIVISIONS.filter((d) => d.region === kr.region)
      p.kr_division = p.kr_division_registry || attachDivision.get(p.id) || divisionOfText(p.address, p.tourapi?.addr1, p.city_ko) || (one.length === 1 ? one[0].key : null)
      if (p.kr_division && one.length && !one.some((d) => d.key === p.kr_division)) p.kr_division = null
    }
    if (kr.region) p.field_sources = { ...(p.field_sources || {}), kr_region: { editorial: 'editorial', curated_seoul: 'curated', curated_registry: 'curated', p131: 'wikidata', p131_labels: 'wikidata', tourapi_ldong: 'tourapi', tourapi_areacode: 'tourapi' }[kr.rule] || (String(kr.rule).startsWith('commons_parent') ? 'derived:commons_parent_category' : 'derived:gazetteer') }
    if (p.country_iso2 === 'KR') {
      krDecisions.push({ id: p.id, qid: p.qid || null, name: p.name_ko || p.name_en || p.name_original, ...kr })
      // 시·군·구 for the drill-down: the administrative chain's Korean labels, else the address; never guessed.
      const chain = p.qid && facts.get(p.qid) ? krPlaceFromChain(facts.get(p.qid).p131, auxMap) : { city_ko: null, district: null }
      const addr = koreanPlaceOf(p.address || p.tourapi?.addr1 || '')
      p.field_sources = { ...(p.field_sources || {}) }
      if (!p.city_ko && (chain.city_ko || addr.city_ko)) { p.city_ko = chain.city_ko || addr.city_ko; p.field_sources.city_ko = chain.city_ko ? 'derived:p131_chain' : 'derived:address' }
      if (!p.district && (chain.district || addr.district) && (!chain.city_ko || !addr.city_ko || chain.city_ko === addr.city_ko || !chain.district)) {
        p.district = chain.district || addr.district; p.field_sources.district = chain.district ? 'derived:p131_chain' : 'derived:address'
      }
    }
    const el = eligibility(p)
    p.eligibility = el
    if (el.eligible) published.push(p)
    else excluded.push({ id: p.id, qid: p.qid, name: p.name_en || p.name_ko || p.name_original, origins: p.origins, reasons: el.reasons, ...(p.place_recovery_failed ? { place: p.place_recovery_failed } : {}) })
  }
  // Route diversity (lib/route-cap.mjs): items found only through a material, genre or movement route are capped per
  // creator and place; the rest wait in the review queue (route_diversity_cap). A curated or editor-approved record is
  // never capped, nor one that is already public; public records this run did not see keep their slots.
  let routeGroups = new Map()
  {
    const { capped, groups } = routeCap(published, { cap: P.wikidata_routes?.max_per_creator_place ?? 6, built: new Set(projects.map((p) => p.id)), previous: prev.records, tracker: state.tracker, aliases: idAliases, compare: compareStrings })
    routeGroups = groups
    for (const p of capped) {
      published.splice(published.indexOf(p), 1)
      p.eligibility = { eligible: false, reasons: ['route_diversity_cap'] }
      excluded.push({ id: p.id, qid: p.qid, name: p.name_en || p.name_ko || p.name_original, origins: p.origins, reasons: ['route_diversity_cap'] })
    }
  }
  // A new record repeating a public record's Commons category (lib/public-duplicates.mjs) waits in the review queue.
  for (const { p, of } of duplicatesOfPublic(published, prev.records, idAliases)) {
    published.splice(published.indexOf(p), 1)
    p.eligibility = { eligible: false, reasons: ['duplicate_of_public_record'] }
    excluded.push({ id: p.id, qid: p.qid, name: p.name_en || p.name_ko || p.name_original, origins: p.origins, reasons: ['duplicate_of_public_record'], duplicate_of: of })
  }
  say(`[pipeline] resolved ${projects.length} projects from ${kept.length} observations: ${published.length} eligible, ${excluded.length} excluded`)

  // ---------------------------------------------------------------- events (Seoul cultural events, lib/seoul-events.mjs)
  // A relevant event names a published project within 300 m: it is listed in that project's record. Otherwise its place
  // is a candidate for an editor (admin-data/candidates.json): never a new public place without an approve decision.
  const SE = P.seoul_events || {}
  const eventLinks = linkEvents(seoulOut?.relevant || [], published, { radiusM: SE.link_radius_m ?? 300 })
  for (const l of eventLinks.linked) {
    const list = (l.project.events ||= [])
    if (list.length < (SE.max_events_per_project ?? 20) && !list.some((e) => e.id === l.event.id)) list.push(eventOut(l.event, { checkedAt: today }))
  }
  for (const p of published) if (p.events) p.events.sort((a, b) => compareStrings(a.start || '9999', b.start || '9999') || compareStrings(a.id, b.id))
  const eventPlaces = eventLinks.unlinked.map((ev) => ({ id: 'place:' + ev.id, kind: 'place_candidate', source: 'seoul_open_data', event: { id: ev.id, kind: ev.kind, title: ev.title, start: ev.start, end: ev.end, status: ev.status, place: ev.place, district: ev.district, org: ev.org, url: ev.url, lat: ev.lat, lng: ev.lng, terms: ev.terms, project_type: ev.project_type }, status: 'needs_review', note: 'An approve decision with this id and the place fields makes it public.' }))
  const sourceCounts = {
    tourapi: { requested: tourOut?.requests ?? 0, received: tourOut?.items?.length ?? 0, relevant: tourOut?.accepted?.length ?? 0, merged: published.filter((p) => p.origins.includes('tourapi') && p.origins.length > 1).length, new_candidates: excluded.filter((x) => String(x.id).startsWith('KTO-')).length, published: published.filter((p) => p.origins.includes('tourapi')).length, probe: false },
    seoul_events: { requested: seoulOut?.requested ?? 0, received: seoulOut?.received ?? 0, relevant: seoulOut?.relevant.length ?? 0, merged: eventLinks.linked.length, new_candidates: eventPlaces.length, published: published.reduce((n, p) => n + (p.events?.length || 0), 0), probe: !!seoulOut?.probe },
  }

  // ---------------------------------------------------------------- images (lib/image-stage.mjs; Korean projects first)
  client.setDeadline(stageDeadline('images'))
  const evidenceByKey = new Map()
  for (const c of evidenceCats) {
    const parent = nightParent(c.title)
    for (const key of [c.qid && 'q:' + c.qid, parent && 'c:' + parent].filter(Boolean)) evidenceByKey.set(key, [...(evidenceByKey.get(key) || []), c.title])
  }
  const krRegionNames = Object.fromEntries(KC.regions.map((r) => [r.key, [r.ko, r.en, ...r.divisions.flatMap((d) => [...(d.ko || []), ...(d.en || [])])]]))
  let imageOut_ = { imageResults: new Map(), imageReview: [], tiles: [], heroOutcome: new Map(), providerLog: [], imageCandidates: [], stats: {} }
  await st.run('images', async () => {
    imageOut_ = await imageStage({ client, cache, P, env, ed, heroAllow, prev, state, published, evidenceByKey, catRules: catRulesLite, krRegionNames, startedAt, err, stages: st })
  })
  const { imageResults, imageReview, tiles: sheetTiles, heroOutcome, providerLog, imageCandidates, keptDrops = [] } = imageOut_
  const imageStats = imageOut_.stats
  // set_image decisions: applied when their project is published.
  for (const [target, list] of ed.setImages || []) for (const d of list) { if (published.some((p) => p.id === target)) { d.entry.status = 'applied'; d.entry.project = target } }

  // Hero allowlist outcomes (hero.json entries and set_hero/unset_hero decisions).
  const publishedIds = new Set(published.map((p) => p.id))
  for (const [key, v] of ed.heroAllow) {
    const [project, file] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)]
    if (!publishedIds.has(project)) continue
    v.entry.status = 'applied'; v.entry.project = project
    const out = heroOutcome.get(key)
    if (v.on && !out?.hero) v.entry.reasons.push(out ? 'not_hero:' + out.reasons.join(',') : 'image_not_a_usable_candidate:' + file)
  }
  const heroList = ed.heroList.map((h) => {
    const out = heroOutcome.get(h.project + '|' + h.image)
    return { project: h.project, image: h.image, note: h.note, status: !publishedIds.has(h.project) ? 'project_not_published' : out?.hero ? 'hero' : out ? 'not_eligible' : imageResults.get(h.project)?.status === 'kept_previous' ? 'not_scored_this_run' : 'image_not_a_usable_candidate', reasons: out?.reasons || [] }
  })

  // ---------------------------------------------------------------- contact sheets (review/contact-sheets/)
  // One set of sheets per kind and provider (hero and featured candidates, cards), Korean projects first; each tile
  // names the image id, provider, original size, sharpness, tier and the project in ASCII (lib/contact-sheet.mjs).
  const sheets = []
  await st.run('contact_sheets', async () => {
    const dir = path.join(dirs.review, 'contact-sheets')
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    // Tiles measured in an earlier run have no image in memory: their small rendition is fetched (a few minutes at most).
    client.setDeadline(Math.min(runDeadline, clock() + (P.images?.contact_sheet_minutes ?? 3) * 60e3))
    sheets.push(...await writeContactSheets(dir, sheetTiles, { err, fetchBytes: (u) => client.bytes(u, { stage: 'contact_sheets', maxBytes: P.images?.max_measure_bytes ?? 12e6 }), maxFetch: P.images?.contact_sheet_fetch_max ?? 300, reviewMaxFetch: P.images?.review_sheet_max ?? 120 }))
    await writeJSON(path.join(dir, 'index.json'), { schema: 2, generated_at: startedAt, about: SHEET_ABOUT, sheets }, { pretty: true })
  })

  // ---------------------------------------------------------------- link checks
  client.setDeadline(stageDeadline('links'))
  let linkRows = []
  await st.run('links', async () => {
    const targets = []
    for (const p of [...published].sort((a, b) => (b.country_iso2 === 'KR' ? 1 : 0) - (a.country_iso2 === 'KR' ? 1 : 0))) {
      if (p.official_url) targets.push({ url: p.official_url, project: p.id, field: 'official_url' })
      for (const s of p.sources) if (!['wikidata', 'wikipedia', 'commons'].includes(s.kind) && s.url !== p.official_url) targets.push({ url: s.url, project: p.id, field: 'source:' + s.id })
    }
    try {
      const r = await checkLinks(targets, { client, cache, ttlHours: P.links?.ttl_hours ?? 168, max: P.links?.max_per_run ?? 400, skipHosts: P.links?.skip_hosts || [], deadline: client.deadline })
      linkRows = r.rows
      status('links', { status: r.unchecked ? 'partial' : 'ok', items: r.checked, errors: [], from_cache: r.from_cache, unchecked: r.unchecked })
    } catch (x) { err('links', x); status('links', { status: 'error', items: 0, errors: [{ message: msg(x) }] }) }
  })

  // ---------------------------------------------------------------- Overpass (optional coordinate confirmation)
  let overpassRows = []
  if (S.overpass?.enabled !== false) {
    client.setDeadline(runDeadline)
    await st.run('overpass', async () => {
      try {
        const r = await checkCoordinates(client, published.filter((p) => p.qid && p.latitude !== null).map((p) => ({ id: p.id, qid: p.qid, lat: p.latitude, lng: p.longitude })), { cache, max: S.overpass?.max_items ?? 50, ttlHours: ttl.overpass ?? 720 })
        overpassRows = r.rows
        status('overpass', { status: r.error ? 'skipped' : 'ok', items: r.asked, errors: r.error ? [{ message: r.error }] : [] })
      } catch (x) { status('overpass', { status: 'skipped', items: 0, errors: [{ message: msg(x) }] }) }
    })
  } else status('overpass', { status: 'disabled', items: 0, errors: [] })

  // ---------------------------------------------------------------- output
  const finishedAt = () => iso(clock())
  const records = []
  const decided = new Set()
  // A previously published project that is now hidden, or ineligible while every source it came from completed, is
  // removed at once; one that is ineligible because a source failed keeps its previous record (trackProjects).
  for (const x of excluded) {
    const origins = state.tracker.projects?.[x.id]?.origins || x.origins
    const complete = sourceStatus.enrich?.status === 'ok' && origins.every((o) => sourceStatus[ORIGIN_SOURCE[o] || o]?.status === 'ok')
    if (complete || x.reasons.includes('hidden_by_editor')) decided.add(x.id)
  }
  for (const x of excluded) for (const [from, to] of idAliases) if (to === x.id && decided.has(x.id)) decided.add(from)
  // A previous record that is never a project (a date or Wikimedia-event name, an item of a never-a-project class, or
  // a Commons category this run rejected) is removed at once rather than carried over as unseen.
  const rejectedCats = new Map([...(categories?.categories?.values() || [])].filter((c) => c.decision === 'rejected').map((c) => [c.title, c.reason]))
  // An evidence root (a city's or province's night photos, e.g. "Night in Seoul", 2026-11-14) is a container, never a
  // project. Only evidence roots: a candidates root could in principle be a work's own category.
  const rootCats = new Set([...(cfg.categories.roots || []), ...(cfg.categories.korea_roots || [])].filter((r) => r.mode === 'evidence').map((r) => r.title))
  const neverRemoved = []
  // So is a previous record an editor hid (the hide finds no built project to apply to while the record is only carried
  // over), and one that came only from the Korean search and that this run saw and refused with its facts in hand
  // (the live 송도달빛축제공원역, refused by the label-only rule a run after it was published).
  const krRefused = new Map(krSearchDecisions.filter((d) => !d.accepted && !d.reasons.includes('no_wikidata_facts')).map((d) => [d.qid, d.reasons]))
  for (const [id, r] of prev.records) {
    if (publishedIds.has(id) || decided.has(id) || r.curated_place_id) continue
    const hid = [id, r.wikidata].filter(Boolean).map((k) => ed.hidden.get(k)).find((h) => h && h.entry.status !== 'superseded')
    if (hid?.hide) { hid.entry.status = 'applied'; hid.entry.project = id }
    const origins = state.tracker.projects?.[id]?.origins || []
    const refused = r.wikidata && origins.length && origins.every((o) => o === 'wikidata_search') ? krRefused.get(r.wikidata) : null
    const f = r.wikidata ? facts.get(r.wikidata) : null
    const never = neverProject({ qid: r.wikidata, name_en: r.name_en, name_ko: r.name_ko, name_original: r.name_original, commons_category: r.commons_category, p31_labels: f?.p31_labels || [] }, { p31: r.wikidata ? entityP31.get(r.wikidata) || [] : [], member: r.wikidata ? neverMember.get(r.wikidata) || [] : [], blocks: neverBlocks, workClasses, workPattern: workOrEvent })
    const cat = r.commons_category && (rejectedCats.has(r.commons_category) ? 'category_rejected:' + rejectedCats.get(r.commons_category) : rootCats.has(r.commons_category) ? 'category_container:evidence_root' : null)
    if (never.length || cat || hid?.hide || refused) { decided.add(id); neverRemoved.push({ id, name: r.name_en || r.name_ko || r.name_original, reasons: [...never, ...(cat ? [cat] : []), ...(hid?.hide ? ['editorial_hide'] : []), ...(refused ? refused.map((x) => 'korea_search:' + x) : [])] }) }
  }
  const publishedInfo = new Map(published.map((p) => [p.id, { origins: p.origins, route_group: routeGroups.get(p.id) ?? null }]))
  const track = trackProjects(state.tracker, prev.records, { published: publishedInfo, decided, sourceStatus, runNo, nowIso: startedAt, staleAfter: P.output?.stale_after_missing_runs ?? 3, aliases: idAliases })
  const carriedIds = new Set(track.carried.map((c) => c.id))
  const count = shardCount(published.length + carriedIds.size, P.output?.shard_target ?? 200)
  // Relations (lib/relations.mjs): the record's own (P361, P179, P276), its events, the editions and parts merged in.
  const relations = relationsOf({ published, facts, categories: categories?.categories || null, placeDecisions: placeOut.decisions, aliases: idAliases })
  for (const p of published) p.relations = relations.get(p.id) || []
  for (const p of published) {
    const ir = imageResults.get(p.id) || { images: [] }
    p.images = ir.images
    p.portraits = ir.portraits || []
    const shard = shardOf(p.id, count)
    const r = publicRecord(p, { shard, addedAt: track.tracker.projects[p.id]?.first_seen || startedAt })
    records.push(r)
    track.tracker.projects[p.id].hash = sha256(stableStringify({ ...r, added_at: null, shard: null })).slice(0, 16)
  }
  for (const id of carriedIds) {
    const old = prev.records.get(id)
    // A record carried over from a v0.17 run gets the v0.18 shape (image objects, kr_region), nothing else changes.
    if (old) records.push({ ...upgradeRecord(old), shard: shardOf(id, count) })
  }
  // One record that fails the published schema is left out (and listed in the report) rather than keeping the whole
  // previous dataset (v0.26.1; on 11-11 06:25 one bad year held back 27 new projects). A record of the previous
  // dataset is kept as it was instead.
  const invalidRecords = []
  for (let i = records.length - 1; i >= 0; i--) {
    const errs = []
    checkRecord(records[i], records[i].id, (ok, at, what) => { if (!ok) errs.push(`${at}: ${what}`); return ok })
    if (!errs.length) continue
    const old = prev.records.get(records[i].id)
    invalidRecords.push({ id: records[i].id, errors: errs.slice(0, 5), kept_previous: !!old })
    if (old) records[i] = { ...upgradeRecord(old), shard: records[i].shard }
    else records.splice(i, 1)
  }
  records.sort((a, b) => compareStrings(a.id, b.id))
  // A carried-over record keeps only relations to records of this dataset.
  const recordIds = new Set(records.map((r) => r.id))
  for (const r of records) if (r.relations?.some((x) => !recordIds.has(x.target))) r.relations = r.relations.filter((x) => recordIds.has(x.target))
  const newIds = records.filter((r) => !prev.records.has(r.id)).map((r) => r.id)
  // A record whose only difference is its images' check date (stamped each day) is not counted as changed.
  const changed = records.filter((r) => prev.records.has(r.id) && stableStringify({ ...withoutCheckDates(prev.records.get(r.id)), shard: null }) !== stableStringify({ ...withoutCheckDates(r), shard: null })).map((r) => r.id)
  // Image audit (lib/image-audit.mjs): counted from these records, the previous dataset and this run's decisions.
  const audit = imageAudit({ records, prevRecords: prev.records, imageReview, imageResults, keptDrops, at: startedAt })
  // Home picks: the hero (approved, tier 1–2), the featured image (≥ 1600 px, reviewed unless from Commons) and the
  // home image of every record (tier ≤ 3 in a dark frame, as measured), with the record's score.
  const picks = new Map()
  for (const r of records) {
    const ir = imageResults.get(r.id)
    // A hero kept from a v0.17 run counts only when its original reaches the fallback width.
    const hero = r.images.find((i) => i.role === 'hero' && i.tier <= 2 && (i.width || 0) >= (P.images?.hero_fallback_min_width ?? 1920)) || null
    const featured = r.images.find((i) => i.role === 'featured') || null
    const own = homeApproved.size ? r.images.find((i) => i.tier <= 3 && homeApproved.has(r.id + '|' + fileKey(i.src))) || null : null
    picks.set(r.id, { hero, featured, home: own ?? ir?.home ?? featured ?? hero ?? null, score: (ir?.score ?? (hero ? 80 : 0)) + (own ? 100 : 0) })
  }
  const sourcesManifest = Object.fromEntries(['wikidata', 'commons', 'wikipedia', 'tourapi', 'seoul_events', 'curated', 'web'].filter((k) => sourceStatus[k]).map((k) => [k, { status: sourceStatus[k].status, last_success: sourceStatus[k].last_success, items: sourceStatus[k].items ?? null }]))
  // Events (lib/registry.mjs): the registry's series and editions, each edition's status in its own time zone. Part of
  // the content hash, so a run publishes when an edition opens or closes.
  const events = buildEvents(registry.records, { now: clock(), published: new Set(records.map((r) => r.id)), generatedAt: startedAt, buildId: null })
  // Ids that merged into another published project (editorial merge, or two records that turned out to be one): the
  // index carries them as moved, so an old link (#place/<id>, p/<id>/) still reaches the project. Chains resolve.
  const publishedIdSet = new Set(records.map((r) => r.id)), moved = {}
  for (const [from] of idAliases) {
    let to = idAliases.get(from)
    for (let i = 0; i < 5 && !publishedIdSet.has(to) && idAliases.has(to); i++) to = idAliases.get(to)
    if (!publishedIdSet.has(from) && publishedIdSet.has(to) && from !== to) moved[from] = to
  }
  // home_shape: raise it when buildHome writes other data from the same records, so the next run publishes it.
  const hashParts = { home_shape: 3, records, events: events.series, ...(homeApproved.size ? { home_photos: [...homeApproved] } : {}), ...(Object.keys(moved).length ? { moved } : {}) }
  const hash = contentHash(hashParts)
  const unchanged = state.runs.last_good?.content_hash === hash && prev.manifest
  const buildId = unchanged ? prev.manifest.build_id : `${compactTime(startedAt).slice(0, 15)}Z-${hash.slice(0, 8)}`
  const generatedAt = unchanged ? prev.manifest.generated_at : startedAt
  const shards = [...new Set(records.map((r) => r.shard))].sort()
  const files = {
    manifest: buildManifest({ buildId, generatedAt, records, shards, sources: unchanged ? prev.manifest.sources : sourcesManifest, events }),
    events: { ...events, build_id: buildId, generated_at: generatedAt },
    index: buildIndex(records, { buildId, moved }),
    home: buildHome(records, picks, { buildId, generatedAt, heroMax: P.output?.home_hero_max ?? 6, featuredMax: P.output?.home_featured ?? 12, eventProjects: [...homeNow, ...events.series.filter((x) => x.project_id && x.editions.some((e) => ['ongoing', 'upcoming'].includes(e.status))).map((x) => x.project_id)] }),
    stats: buildStats(records, { buildId, generatedAt }),
    shards: Object.fromEntries(shards.map((s) => [s, { schema: 1, shard: s, build_id: buildId, projects: records.filter((r) => r.shard === s) }])),
  }
  const validation = checkDataset(files)
  const prevCount = prev.records.size
  const dropGuard = prevCount > 0 && records.length < prevCount * (1 - (P.output?.max_drop_ratio ?? 0.5))
  // Enrichment that stopped early (the time budget, an error) leaves no Wikidata facts, or not the never-a-project
  // classes, and the rules that keep editions, people and places out and find a project's photos (P18, the Commons
  // category) read them. On 2026-11-07 two such runs published 33 new projects (Commons subcategories of a known
  // festival, items of people) and emptied the DDP gallery. Such a run keeps the previous dataset; its cache writes
  // help the next run finish.
  const enrichIncomplete = prevCount > 0 && !enrichFinished
  let publishStatus = 'published'
  if (validation.length) publishStatus = 'kept_previous_invalid_output'
  else if (dropGuard) publishStatus = 'kept_previous_drop_guard'
  else if (enrichIncomplete) publishStatus = 'kept_previous_enrich_incomplete'
  else if (unchanged) publishStatus = 'unchanged'
  const anyPartial = Object.values(sourceStatus).some((s) => s.status === 'partial' || s.status === 'error') || Object.values(st.out).some((s) => s.status !== 'ok')
  if (publishStatus === 'published' || publishStatus === 'unchanged') {
    const staging = dirs.site + '.staging-' + process.pid
    await rm(staging, { recursive: true, force: true })
    await mkdir(path.join(staging, 'projects'), { recursive: true })
    await writeJSON(path.join(staging, 'manifest.json'), files.manifest, { pretty: true })
    await writeJSON(path.join(staging, 'index.json'), files.index)
    await writeJSON(path.join(staging, 'home.json'), files.home)
    await writeJSON(path.join(staging, 'stats.json'), files.stats)
    await writeJSON(path.join(staging, 'events.json'), files.events)
    for (const [s, v] of Object.entries(files.shards)) await writeJSON(path.join(staging, 'projects', s + '.json'), v)
    await swapDir(staging, dirs.site)
  }
  const published_ = publishStatus === 'published' || publishStatus === 'unchanged'
  // status.json (every run, also when the previous dataset is kept): when the archive last checked its sources and
  // when its data last changed, so the site never shows a run that found nothing new as an update.
  if (existsSync(path.join(dirs.site, 'manifest.json'))) {
    const live = published_ ? { build_id: buildId, generated_at: generatedAt } : { build_id: prev.manifest?.build_id ?? null, generated_at: prev.manifest?.generated_at ?? null }
    await writeJSON(path.join(dirs.site, 'status.json'), {
      schema: 1,
      about: 'last_check_at: when the collector last ran (its outcome in last_check); data_changed_at: when the published data last changed (the build it belongs to). A run that changed nothing moves only last_check_at.',
      last_check_at: startedAt,
      last_check: { outcome: publishStatus, status: anyPartial ? 'partial' : 'ok', new: published_ && !unchanged ? newIds.length : 0, changed: published_ && !unchanged ? changed.length : 0, removed: published_ && !unchanged ? track.removed.length : 0 },
      data_changed_at: live.generated_at,
      build_id: live.build_id,
      recent: published_ && !unchanged ? { new: newIds.slice(0, 50), changed: changed.slice(0, 50) } : (prevStatus?.recent ?? { new: [], changed: [] }),
    }, { pretty: true })
  }
  say(`[pipeline] output: ${publishStatus}, ${records.length} projects (${newIds.length} new, ${changed.length} changed, ${track.removed.length} removed, ${track.carried.length} carried over), build ${buildId}`)

  // ---------------------------------------------------------------- admin-data, review, state
  const decisions = finishLog(ed)
  const heroCandidates = sheetTiles.filter((t) => t.kind === 'hero' && t.hero_candidate && !t.allowlisted).length
  const candidates = mergeCandidates(state.candidates, webOut?.items || [], { now: clock() })
  const reviewQueue = Object.values(candidates).filter((c) => c.status === 'needs_review' || c.status === 'uncertain').length
  // Suspected duplicates: pairs the merge rules refused to join (two QIDs) that are still separate projects.
  const dupes = (clusters?.conflicts || []).map((c) => ({ rule: c.reason, qids: c.qids, detail: c.detail ?? null, projects: uniq(c.qids.map((q) => projects.find((p) => (p.all_qids || []).includes(q))?.id)) })).filter((d) => d.projects.length > 1)
  // Published twice under the same distinctive name in one country (one has no coordinates, so rule 3 cannot join them),
  // and the twins the country recovery kept out (lib/places.mjs duplicate_of_project): an editor merges them.
  const twinSeen = new Set()
  for (const p of published) {
    const t = sameNameAs(p, published)
    const key = [p.id, t].sort().join('|')
    if (t && !twinSeen.has(key)) { twinSeen.add(key); dupes.push({ rule: 'same_name_same_country', qids: uniq([p.qid, published.find((x) => x.id === t)?.qid].filter(Boolean)), detail: { name: p.name_en || p.name_ko || p.name_original, country_iso2: p.country_iso2 }, projects: [p.id, t].sort() }) }
  }
  for (const d of placeOut.decisions.filter((x) => x.outcome === 'duplicate_of_project')) dupes.push({ rule: 'duplicate_of_project', qids: [d.qid].filter(Boolean), detail: { name: d.name, category: d.category ?? null, kept_out: d.id }, projects: [d.id, d.duplicate_of] })
  const quality = {
    schema: 1, build_id: buildId, generated_at: startedAt,
    // v0.26.1: why each project still has no image: what was searched this run (or that it kept the previous result),
    // how many candidates were found and why they were refused. The next run searches these first (image-stage order).
    missing_images: records.filter((r) => !r.images.length).map((r) => {
      const rv = imageReview.find((x) => x.project === r.id)
      const cands = rv?.candidates || []
      const reasons = {}
      for (const c of cands) for (const x of c.reasons || []) reasons[x] = (reasons[x] || 0) + 1
      const p = published.find((x) => x.id === r.id)
      const searched = rv ? uniq(['commons_p18', p?.wiki_titles?.length && 'wikipedia_lead_image', (p?.image_categories || []).length && 'commons_category', p?.qid && 'commons_depicts', ...((rv.providers || []).map((x) => x.provider))].filter(Boolean)) : []
      return { id: r.id, name: r.name_en || r.name_ko, project_type: r.project_type, country_iso2: r.country_iso2, searched_this_run: !!rv, searched, candidates: cands.length, refused: reasons, has_wikidata: !!r.wikidata, articles: p?.wiki_titles?.length ?? 0 }
    }),
    no_home_image: records.filter((r) => !picks.get(r.id)?.home && r.images.length).map((r) => ({ id: r.id, best_tier: Math.min(...r.images.map((i) => i.tier)) })),
    broken_links: linkRows.filter((l) => l.state === 'broken').map((l) => ({ project: l.project, field: l.field, url: l.url, http_status: l.http_status, reason: l.reason, consecutive_failures: l.consecutive_failures, checked_at: l.checked_at })),
    robots_disallowed: linkRows.filter((l) => l.state === 'robots_disallowed').map((l) => ({ project: l.project, url: l.url })),
    suspected_duplicates: dupes,
    stale: track.stale,
    low_confidence_types: published.filter((p) => p.type_low_confidence).map((p) => ({ id: p.id, project_type: p.project_type, type_source: p.type_source })),
    excluded: excluded.sort((a, b) => compareStrings(a.id, b.id)),
    coordinate_checks: overpassRows.filter((r) => r.status === 'mismatch'),
    image_rejections: imageStats.rejected,
  }
  const counts = {
    observations: observations.length, observations_kept: kept.length, projects_built: projects.length, collected: projects.length, eligible: published.length, published: records.length,
    kr: records.filter((r) => r.country_iso2 === 'KR').length, foreign: records.filter((r) => r.country_iso2 !== 'KR').length, kr_with_region: records.filter((r) => r.kr_region).length,
    new: newIds.length, changed: changed.length, merged: merges.length + ed.merges.filter((m) => m.entry.status === 'applied').length,
    removed: track.removed.length, carried_over: track.carried.length, stale: track.stale.length, excluded: excluded.length,
    with_images: records.filter((r) => r.images.length).length, with_hero: records.filter((r) => r.images.some((i) => i.role === 'hero')).length,
    hero_candidates_awaiting_review: heroCandidates, candidates_awaiting_review: reviewQueue,
  }
  const report = {
    schema: 1,
    run: {
      number: runNo, started_at: startedAt, finished_at: finishedAt(), duration_ms: clock() - t0, budget_minutes: P.budget_minutes,
      status: !published_ ? publishStatus : anyPartial ? 'partial' : 'ok', publish: publishStatus, build_id: published_ ? buildId : prev.manifest?.build_id ?? null,
      validation_errors: validation.slice(0, 50), drop_guard: dropGuard ? { previous: prevCount, now: records.length } : null, user_agent: USER_AGENT,
    },
    stages: st.out,
    sources: Object.fromEntries(Object.entries(sourceStatus).map(([k, v]) => [k, { ...v, errors: (v.errors || []).slice(0, 20), consecutive_failures: 0 }])),
    http: client.stats,
    reachability: Object.fromEntries(Object.entries(client.stats).map(([host, s]) => [host, s.ok + s.not_modified + s.cached > 0 ? 'reachable' : s.requests ? 'failed' : 'not_used'])),
    cache: { sizes: cache.sizes(), ...cache.stats },
    counts,
    images: { ...imageStats, hero: files.home.hero.length, contact_sheets: sheets.map((s) => s.sheet) },
    image_audit: audit.summary,
    places: placeOut.stats,
    // Korean public data: requests, rows received, relevant items, merged into known projects, new place candidates and
    // what reached the public dataset (docs/PUBLIC_DATA.md).
    public_data: sourceCounts,
    invalid_records: invalidRecords,
    // The research registry and the events file (lib/registry.mjs): records by confidence, the ones published, the
    // problems that kept a record out, and the editions by status.
    registry: {
      files: registry.files,
      records: registry.records.length,
      by_confidence: registry.records.reduce((o, r) => { o[r.confidence] = (o[r.confidence] || 0) + 1; return o }, {}),
      attached: registry.records.filter((r) => r.attach_to).length,
      published: records.filter((r) => registry.records.some((x) => x.id === r.id)).length,
      review_queue: registry.records.filter((r) => r.confidence === 'C').map((r) => ({ id: r.id, name: r.name_ko || r.name_en, note: r.review_note || null })),
      problems: registry.problems,
      events: events.counts,
    },
    changes: { new: newIds.slice(0, 200), changed: changed.slice(0, 200), removed: track.removed, carried_over: track.carried, merges: [...merges, ...ed.merges.filter((m) => m.entry.status === 'applied').map((m) => ({ rule: 'editorial_merge', a: m.from, b: m.into }))] },
    decisions,
    hero_list: heroList,
    warnings: categories?.warnings ?? [],
    review_queue: { candidates: reviewQueue, hero_candidates: heroCandidates },
    errors,
  }
  state.failures = updateFailures(state.failures, sourceStatus, startedAt)
  for (const [k, v] of Object.entries(report.sources)) v.consecutive_failures = state.failures.sources?.[k]?.consecutive_failures ?? 0
  const candidatesOut = {
    schema: 1, generated_at: startedAt,
    about: 'Web-derived candidates (GDELT, RSS; NAVER/Brave when keyed). Never public until an editorial approve decision names one (editorial/decisions/*.json with target = candidate id and fields). image_candidates: NAVER image search results (discovery only, never displayed) and provider images awaiting an approve_image after the contact-sheet review; tourapi: accepted TourAPI items that are not public yet (no public source).',
    candidates: Object.values(candidates).sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || compareStrings(a.id, b.id)),
    image_candidates: imageCandidates,
    event_places: eventPlaces,
    tourapi: (tourOut?.accepted || []).filter((t) => excluded.some((x) => x.id === 'KTO-' + t.contentid)).map((t) => ({ id: 'KTO-' + t.contentid, title: t.title, addr1: t.addr1, terms: t.decision.terms, project_type: t.decision.project_type, reasons: excluded.find((x) => x.id === 'KTO-' + t.contentid)?.reasons || [] })),
  }
  // v2.0: the image inventory (lib/image-inventory.mjs): status, failure reason and next action per project.
  // The previous inventory gives each missing photo its history and this run's gains and losses.
  const previousInventory = await readJSON(path.join(dirs.admin, 'image-inventory.json'), null)
  const inventory = imageInventory({ records, imageReview, missingImages: quality.missing_images, tourApiKey: !!env.TOURAPI_SERVICE_KEY, at: startedAt, previous: previousInventory, imageErrors: errors.filter((e) => String(e.stage || '').startsWith('images')), decisions })
  report.image_inventory = inventory.json.summary
  const adminErrors = [...checkReport(report), ...checkQuality(quality), ...checkCandidates(candidatesOut)]
  if (adminErrors.length) report.run.admin_validation_errors = adminErrors.slice(0, 50)
  const adminStaging = dirs.admin + '.staging-' + process.pid
  await rm(adminStaging, { recursive: true, force: true })
  await mkdir(adminStaging, { recursive: true })
  await writeJSON(path.join(adminStaging, 'report.json'), report, { pretty: true })
  await writeJSON(path.join(adminStaging, 'quality.json'), quality, { pretty: true })
  await writeJSON(path.join(adminStaging, 'candidates.json'), candidatesOut)
  await writeJSON(path.join(adminStaging, 'image-inventory.json'), inventory.json, { pretty: true })
  await writeFileAtomic(path.join(adminStaging, 'image-inventory.csv'), inventory.csv)
  await writeFileAtomic(path.join(adminStaging, 'image-status.md'), inventoryMarkdown(inventory.json))
  await swapDir(adminStaging, dirs.admin)

  // review/: logs of every live query result and decision (not published).
  await writeJSON(path.join(dirs.review, 'classes.json'), { schema: 1, at: startedAt, classes: classReview?.classes ?? null, blocklist: classReview?.blocklist ?? null, blocklist_active: [...blockActive].sort(), never_project: { classes: neverBlocks.map((b) => b.qid), decisions: neverDecisions, removed_previous: neverRemoved, errors: neverErrors }, instances_per_class: classReview?.instances?.perClass ?? null, errors: classReview?.errors ?? [] }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'properties.json'), { schema: 1, at: startedAt, properties: classReview?.properties ?? null, not_used_this_run: [...badProps] }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'categories.json'), { schema: 1, at: startedAt, partial: categories?.partial ?? null, errors: categories?.errors ?? [], decisions: [...(categories?.categories?.values() || [])].sort((a, b) => compareStrings(a.title, b.title)) }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'wikipedia.json'), { schema: 1, at: startedAt, accept_score: accept, hits: wikiHits, entity_decisions: wikiDecisions }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'images.json'), { schema: 2, at: startedAt, about: 'Per project: every image candidate (Commons and the other providers) with rights, identity, keyword evidence, visual and quality measurements, tier, approval, the hero and featured decisions and the near-duplicates removed.', projects: imageReview }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'image-audit.json'), audit.file, { pretty: true })
  await writeJSON(path.join(dirs.review, 'providers.json'), { schema: 1, at: startedAt, about: 'Image provider requests of this run: TourAPI name matches, caps reached, errors, failed searches answered from the last answer (stale; keys never appear).', stats: { requests: imageStats.provider_requests, new_requests: imageStats.provider_new_requests, errors: imageStats.provider_errors, stale: imageStats.provider_stale, rejected: imageStats.provider_rejected, openverse_rate_limit: imageStats.openverse_rate_limit }, log: providerLog.slice(0, 2000) }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'web.json'), { schema: 1, at: startedAt, rules: webOut?.results ?? null, errors: webOut?.errors ?? [] }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'http-log.json'), { schema: 1, at: startedAt, entries: httpLog }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'places.json'), { schema: 1, at: startedAt, about: 'Country and location recovery (lib/places.mjs): projects whose only eligibility failures were a missing country or location, the evidence found (parent categories and their items, the category name, file geotags inside country borders, the item coordinates; the Wikipedia language as weak corroboration only) and the decision. Conflicting evidence leaves a project excluded.', stats: placeOut.stats, decisions: placeOut.decisions }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'seoul-events.json'), {
    schema: 1, at: startedAt,
    about: 'Seoul cultural events (OA-15486 culturalEventInfo): without SEOUL_OPEN_DATA_KEY one probe with the sample key (reachability and the live field names; never published). Every event with its relevance decision; the relevant ones linked to a project (name within 300 m) or listed as place candidates. Keys never appear.',
    dataset: SEOUL_DATASET, status: sourceStatus.seoul_events ?? null, probe: seoulOut?.probe ?? null, probe_result: seoulOut?.probe_result ?? null,
    fields: seoulOut?.fields ?? [], total: seoulOut?.total ?? null, counts: sourceCounts.seoul_events,
    linked: eventLinks.linked.map((l) => ({ event: l.event.id, title: l.event.title, project: l.project.id, by: l.by, name: l.name, distance_m: l.distance_m })),
    // Every relevant event and the first 300 others (the whole list is ~20,000 rows).
    events: [...(seoulOut?.events || []).filter((e) => e.decision?.relevant), ...(seoulOut?.events || []).filter((e) => !e.decision?.relevant).slice(0, 300)],
    decisions: (seoulOut?.events || []).reduce((o, e) => { const k = e.decision?.relevant ? (e.status === 'ended' ? 'relevant_ended' : 'relevant') : (e.decision?.reasons || []).slice(-1)[0] || 'other'; o[k] = (o[k] || 0) + 1; return o }, {}),
    errors: seoulOut?.errors ?? [],
  }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'tourapi.json'), { schema: 1, at: startedAt, about: 'TourAPI KorService2 keyword discovery: every item seen, the terms found in its title or overview, the classifier verdict and the decision. Accepted items become projects (origin tourapi) when they also have a public source (their homepage) or merge with a known project.', status: sourceStatus.tourapi ?? null, overviews_read: tourOut?.overviews_read ?? 0, items: tourOut?.items ?? [], errors: tourOut?.errors ?? [] }, { pretty: true })
  await writeJSON(path.join(dirs.review, 'korea.json'), {
    schema: 1, at: startedAt,
    about: 'Korea first: the live first-level divisions of South Korea (wd:Q884 p:P150 with ISO 3166-2 codes) and the region each maps to, the configured expectations compared with them, the Korean class instances per class, and the kr_region decision of every Korean project with the rule that made it.',
    country: classReview?.items?.find((x) => x.qid === KC.country.qid) ?? null,
    divisions: krDiv ? { from: krDiv.from, list: krDiv.divisions, expected: krDiv.expected, errors: krDiv.errors } : null,
    class_instances: krInst?.perClass ?? null,
    class_query_example: classReview?.classes?.[0] ? countryClassInstancesQuery(classReview.classes[0].qid, KC.country.qid, KO.class_instance_limit ?? 2000) : null,
    search: { terms: krSearch.terms, label_scan: krSearch.label_scan ?? null, items: krSearch.byQid.size, errors: krSearch.errors, decisions: krSearchDecisions.sort((a, b) => compareStrings(a.qid, b.qid)) },
    probes: (krProbes || []).map((pr) => ({ ...pr, found_by: pr.qid ? [krInst?.byQid.has(pr.qid) && 'class_query', krSearch.byQid.has(pr.qid) && 'wikidata_search', wikiHits.some((h) => h.qid === pr.qid && h.lang === 'ko') && 'kowiki_search', published.some((p) => p.qid === pr.qid || (p.all_qids || []).includes(pr.qid)) && 'published'].filter(Boolean) : [] })),
    regions: Object.fromEntries(KR_REGIONS.map((k) => [k, krDecisions.filter((d) => d.region === k).length])),
    decisions: krDecisions.sort((a, b) => compareStrings(a.id, b.id)),
  }, { pretty: true })

  state.runs = { schema: 1, runs: runNo, last_run: { at: startedAt, status: report.run.status, build_id: report.run.build_id, duration_ms: report.run.duration_ms }, last_good: published_ ? { build_id: buildId, at: generatedAt, projects: records.length, content_hash: hash } : state.runs.last_good }
  if (published_) state.tracker = track.tracker
  state.webRules = webOut?.state ?? state.webRules
  if (published_) state.imagePicks = Object.fromEntries(records.map((r) => [r.id, { home: picks.get(r.id)?.home?.id ?? null, score: picks.get(r.id)?.score ?? 0 }]).filter(([, v]) => v.home))
  state.candidates = candidates
  await saveState(dirs.state, state)
  await cache.save()
  say(`[pipeline] done: ${report.run.status} in ${Math.round(report.run.duration_ms / 1000)} s; report admin-data/report.json`)
  return { report, quality, files: published_ ? files : null, publishStatus, buildId: report.run.build_id }
}

// ---------------------------------------------------------------- CLI
/**
 * Markdown summary of a run (GitHub Actions step summary): status, the counts (collected, eligible, published, Korean
 * and foreign), images by provider with the hero and below-threshold counts, and the failures.
 */
export function runSummary(report) {
  const c = report.counts || {}, im = report.images || {}
  const n = (v) => (Number.isFinite(v) ? v : 0)
  const providers = Object.entries(im.by_provider || {}).filter(([, v]) => v).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const failing = Object.entries(report.sources || {}).filter(([, v]) => v.status === 'error' || v.status === 'partial')
  const lines = [
    `### Collect: ${report.run.status} (${report.run.publish})`, '',
    `- build: \`${report.run.build_id ?? '-'}\`, ${Math.round((report.run.duration_ms || 0) / 1000)} s of a ${report.run.budget_minutes} min budget`,
    `- projects: ${n(c.collected ?? c.projects_built)} collected, ${n(c.eligible)} eligible, ${n(c.published)} published (${n(c.kr)} Korean, ${n(c.foreign)} foreign; ${n(c.kr_with_region)} Korean with a region)`,
    `- changes: ${n(c.new)} new, ${n(c.changed)} changed, ${n(c.removed)} removed, ${n(c.carried_over)} carried over, ${n(c.excluded)} excluded`,
    `- images: ${n(c.with_images)} projects with images, ${n(c.with_hero)} with a hero; ${n(im.hero)} hero images on the home page, ${n(im.below_threshold)} images below their role's width target`,
    `- images by provider: ${providers.length ? providers.map(([k, v]) => `${k} ${v}`).join(', ') : 'none'}`,
    `- review: ${n(c.hero_candidates_awaiting_review)} hero candidates, ${n(im.awaiting_review)} images awaiting review, ${n(c.candidates_awaiting_review)} web candidates`,
    `- failures: ${failing.length ? failing.map(([k, v]) => `${k} ${v.status}${v.consecutive_failures ? ` (${v.consecutive_failures} in a row)` : ''}`).join(', ') : 'none'}; ${(report.errors || []).length} errors logged`,
    '', '| source | status | items | consecutive failures |', '|---|---|---|---|',
    ...Object.entries(report.sources || {}).map(([k, v]) => `| ${k} | ${v.status} | ${v.items ?? ''} | ${v.consecutive_failures ?? 0} |`),
    '',
    ...auditSummary(report.image_audit),
    ...publicDataSummary(report.public_data),
    ...registrySummary(report.registry),
  ]
  return lines.join('\n') + '\n'
}

/** The research registry and the events (v0.26). */
function registrySummary(rg) {
  if (!rg) return []
  const e = rg.events || {}
  return ['#### Registry and events', '',
    `- records: ${rg.records} (${Object.entries(rg.by_confidence || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}), ${rg.published} published, ${rg.attached} add editions to existing projects, ${(rg.review_queue || []).length} waiting for review, ${(rg.problems || []).length} invalid`,
    `- events: ${e.series ?? 0} series, ${e.editions ?? 0} editions — ${e.ongoing ?? 0} ongoing, ${e.upcoming ?? 0} upcoming, ${e.ended ?? 0} ended, ${e.cancelled ?? 0} cancelled, ${e.postponed ?? 0} postponed, ${e.unconfirmed ?? 0} unconfirmed`, '']
}

/** Markdown table of the Korean public data sources' counts. */
function publicDataSummary(pd) {
  if (!pd) return []
  return ['#### Korean public data', '', '| source | requested | received | relevant | merged | new candidates | published |', '|---|---|---|---|---|---|---|',
    ...Object.entries(pd).map(([k, v]) => `| ${k}${v.probe ? ' (sample probe, never published)' : ''} | ${v.requested} | ${v.received} | ${v.relevant} | ${v.merged} | ${v.new_candidates} | ${v.published} |`), '']
}

function args(argv) {
  const out = {}
  for (const a of argv) { const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a); if (m) out[m[1]] = m[2] ?? true }
  return out
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const a = args(process.argv.slice(2))
  const dataDir = a.data || path.resolve(PROJECT_ROOT, '..', 'data')
  const editorialDir = a.editorial || (existsSync(path.join(PROJECT_ROOT, 'editorial')) ? path.join(PROJECT_ROOT, 'editorial') : null)
  const overrides = { pipeline: {} }
  if (a.budget) overrides.pipeline.budget_minutes = Number(a.budget)
  let fetchImpl = globalThis.fetch, clock = Date.now, sleep = defaultSleep, runEnv = process.env
  if (a.fixtures) {
    // Recorded responses only (tests/fixtures/pipeline): no network, a virtual clock.
    const fx = await import(pathToFileURL(path.join(PROJECT_ROOT, 'tests/fixtures/pipeline/fake-fetch.mjs')).href)
    const env = fx.fixtureEnvironment({ start: a.now ? Date.parse(a.now) : Date.parse('2026-10-20T06:17:00Z') })
    fetchImpl = env.fetch; clock = env.clock; sleep = env.sleep; runEnv = { ...fx.FIXTURE_ENV }
    Object.assign(overrides, fx.FIXTURE_OVERRIDES)
    overrides.pipeline = { ...fx.FIXTURE_OVERRIDES.pipeline, ...overrides.pipeline }
  }
  try {
    // A run that kept the previous dataset still exits 0: its report, review logs and state are committed.
    const r = await runPipeline({ dataDir, editorialDir, fetch: fetchImpl, clock, sleep, overrides, env: runEnv })
    console.log(`[pipeline] status ${r.report.run.status}, publish ${r.publishStatus}, build ${r.buildId}`)
    // On GitHub Actions: step outputs for the next jobs and a summary on the run page.
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `build_id=${r.buildId ?? ''}\nstatus=${r.report.run.status}\npublish=${r.publishStatus}\n`)
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, runSummary(r.report))
  } catch (e) {
    console.error('[pipeline] failed:', errorText(e), e?.stack || '')
    process.exitCode = 1
  }
}
