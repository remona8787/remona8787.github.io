// The representative works (editorial/research/*.json): technical and architectural facts researched per value.
// {schema: 1, records: [{target, name_ko?, summary_ko?: {value, sources: [n]}, fields: {field: {value, source: n}},
//  credits: [{role, name, name_en?, source: n}], sources: [{url, kind, publisher, checked_at}], open: [text]}]}
// Every value names one of the record's sources (1-based). A value no source states is not in the file: it is listed
// under open and stays empty in the archive. An unknown field, vocabulary key or source number stops the build.
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'

const T = createRequire(import.meta.url)('../../site-public-cleared/archive-taxonomy.js')
const YEARS = ['year_installed', 'year_completed', 'year_operating_since', 'year_ended']
const VOCAB = { installation_method: 'installation_method', envelope_type: 'envelope_type', operating_status: 'operating_status' }
const VOCAB_LISTS = { technologies: 'technology', content_types: 'content_type', spatial_context: 'spatial_context' }
export const RESEARCH_FIELDS = [...Object.keys(VOCAB), ...Object.keys(VOCAB_LISTS), ...YEARS, 'display_area_m2', 'resolution_text', 'facade_composition', 'interactive']
const KINDS = new Set(['official', 'public_agency', 'academic', 'specialist_media', 'news', 'wikipedia', 'reference'])
const ID = /^(Q\d+|SEOUL\d{3}|CAT-[0-9A-Z]{7}|REG-[A-Z]{2}-\d{4})$/

/** Every problem of one record (empty when it is valid). */
export function validateResearch(r) {
  const bad = [], need = (ok, what) => { if (!ok) bad.push(what) }
  need(ID.test(r?.target || ''), 'target')
  const n = Array.isArray(r?.sources) ? r.sources.length : 0
  need(n > 0, 'sources')
  for (const s of r?.sources || []) need(/^https:\/\/\S+$/.test(s.url || '') && KINDS.has(s.kind) && !!s.publisher, 'source ' + s.url)
  const src = (k, what) => need(Number.isInteger(k) && k >= 1 && k <= n, what + ' names a source')
  for (const [k, f] of Object.entries(r?.fields || {})) {
    const v = f?.value
    if (VOCAB[k]) need(T.valid(VOCAB[k], v), k)
    else if (VOCAB_LISTS[k]) need(Array.isArray(v) && v.length > 0 && v.every((x) => T.valid(VOCAB_LISTS[k], x)), k)
    else if (YEARS.includes(k)) need(Number.isInteger(v) && v >= 1800 && v <= 2100, k)
    else if (k === 'display_area_m2') need(typeof v === 'number' && v > 0, k)
    else if (k === 'interactive') need(typeof v === 'boolean', k)
    else if (k === 'resolution_text' || k === 'facade_composition') need(typeof v === 'string' && v.length > 0 && v.length <= 160, k)
    else bad.push('unknown field ' + k)
    src(f?.source, k)
  }
  for (const c of r?.credits || []) { need(T.valid('credit_role', c.role) && !!c.name, 'credit'); src(c.source, 'credit ' + c.name) }
  if (r?.summary_ko) { need(typeof r.summary_ko.value === 'string' && r.summary_ko.value.length <= 400, 'summary_ko'); for (const k of r.summary_ko.sources || [null]) src(k, 'summary_ko') }
  return bad
}

/** Every research file of the directory → Map(target → record). A problem throws: the file is written by an editor. */
export async function loadResearch(dir) {
  const out = new Map()
  if (!dir || !existsSync(dir)) return out
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json')).sort()) {
    for (const r of JSON.parse(await readFile(path.join(dir, f), 'utf8')).records || []) {
      const bad = validateResearch(r)
      if (out.has(r.target)) bad.push('duplicate target')
      if (bad.length) throw Error(`${f} ${r?.target}: ${bad.join(', ')}`)
      out.set(r.target, r)
    }
  }
  return out
}

const nameKey = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[^0-9a-z가-힣]+/g, '')

/** Puts a record's researched facts on the built project; the sources join the project's own. */
export function applyResearch(map, p) {
  const r = [p.id, p.qid, p.curated_id, ...(p.merged_ids || [])].map((id) => map.get(id)).find(Boolean)
  if (!r) return p
  p.sources = [...(p.sources || [])]
  const ids = r.sources.map((s, i) => {
    const old = p.sources.find((x) => x.url === s.url)
    if (old) return old.id
    const id = 'research:' + (i + 1)
    p.sources.push({ id, kind: s.kind, title: s.publisher, url: s.url, publisher: s.publisher })
    return id
  })
  const fs = p.field_sources = { ...(p.field_sources || {}) }
  p.research = {}
  for (const [k, f] of Object.entries(r.fields)) {
    if (YEARS.includes(k) || k === 'operating_status') p[k] = f.value
    else p.research[k] = f.value
    fs[k] = ids[f.source - 1]
  }
  // A Korean name only where the collected record has none: the editor's rendering of the original name.
  if (r.name_ko && !p.name_ko) { p.name_ko = r.name_ko; fs.name_ko = 'editorial' }
  if (r.summary_ko) { p.description_ko = r.summary_ko.value; fs.description_ko = ids[r.summary_ko.sources[0] - 1] }
  const seen = new Set((p.credits || []).flatMap((c) => [c.name, c.name_en]).filter(Boolean).map(nameKey))
  const add = r.credits.filter((c) => !seen.has(nameKey(c.name)) && !(c.name_en && seen.has(nameKey(c.name_en))))
  if (add.length) {
    p.credits = [...(p.credits || []), ...add.map((c) => ({ role: c.role, name: c.name, name_en: c.name_en ?? null, wikidata_qid: null }))]
    if (!fs.credits) fs.credits = ids[add[0].source - 1]
  }
  return p
}
