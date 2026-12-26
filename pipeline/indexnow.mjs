// Notify participating search engines only after the canonical site passes live verification.
// Public ownership key, not an API credential. State stays in data/review/live, outside the website.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
const ORIGIN = 'https://remona8787.github.io'
const KEY = 'd3ed913824b986c083f80fb189e269cb'
const ENDPOINT = 'https://api.indexnow.org/indexnow'
const STATIC_PATHS = ['/', '/about.html', '/updates.html', '/discover.html', '/events-guide.html', '/research-guide.html', '/share.html']
// City and event guides (scripts/landing-pages.mjs), listed in the sitemap by the deploy.
const GUIDE = /^\/(?:events|city(?:\/[a-z0-9-]+)?)\/$/
const sha = value => createHash('sha256').update(value).digest('hex').slice(0, 24)
function canonicalPath(value) {
  try {
    const u = new URL(value)
    return u.origin === ORIGIN && !u.search && !u.hash && (STATIC_PATHS.includes(u.pathname) || /^\/p\/(?:[A-Za-z0-9_-]+\/)?$/.test(u.pathname) || GUIDE.test(u.pathname)) ? u.href : null
  } catch { return null }
}
export function changedUrls(previous, current, initial) {
  // On onboarding, only pages changed in the launch are announced; existing case URLs establish a baseline.
  // Later runs announce new/deleted cases or observable index-row changes, not every URL every day.
  if (initial) return STATIC_PATHS.map(p => ORIGIN + p).filter(u => Object.hasOwn(current, u))
  return [...new Set([...Object.keys(current), ...Object.keys(previous)])]
    .filter(u => canonicalPath(u) && previous[u] !== current[u])
    .sort()
}
export async function notifySearch({site, outDir, fetch = globalThis.fetch, now = () => new Date().toISOString()}) {
  if (new URL(site).origin !== ORIGIN) return { status:'skipped_noncanonical' }
  const statePath = path.join(outDir,'indexnow-state.json')
  const reportPath = path.join(outDir,'indexnow.json')
  let previous = null
  try { previous = JSON.parse(await readFile(statePath,'utf8')) } catch (e) { if(e.code !== 'ENOENT') throw e }
  if (previous && (previous.schema !== 1 || !previous.pages || Array.isArray(previous.pages))) throw new Error('invalid IndexNow state')
  const report = {schema:1,checked_at:now(),host:new URL(ORIGIN).host,status:'pending',submitted:0,http_status:null,urls:[]}
  const get = async (p) => {
    const r = await fetch(ORIGIN+p,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)})
    if (!r.ok) throw new Error(p+' HTTP '+r.status)
    return r.text()
  }
  try {
    const ownership = await get('/'+KEY+'.txt')
    if (ownership.trim() !== KEY) throw new Error('public ownership key mismatch')
    const sitemap = await get('/sitemap.xml')
    const index = JSON.parse(await get('/data/index.json'))
    const idCol = index.fields?.indexOf('id')
    if (!(idCol >= 0) || !Array.isArray(index.rows) || !index.rows.length) throw new Error('invalid live index')
    const rows = new Map(index.rows.map(row => [String(row[idCol]), row]))
    const current = {}
    const staticUrls = new Set(STATIC_PATHS.map(p=>ORIGIN+p))
    for(const match of sitemap.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>[\s\S]*?<\/url>/g)){
      const url = canonicalPath(match[1])
      if (!url) continue
      const p = new URL(url).pathname
      if (staticUrls.has(url)) continue
      if (GUIDE.test(p)) { current[url] = sha(await get(p)); continue }
      if (p === '/p/') {
        current[url] = sha(JSON.stringify([...rows.keys()].sort()))
      } else {
        const id = decodeURIComponent(p.split('/')[2])
        if(rows.has(id)) current[url] = sha(JSON.stringify([rows.get(id), index.location_precision?.[id] ?? null, match[0]]))
      }
    }
    // An inconsistent sitemap must never be interpreted as mass deletions.
    if(Object.keys(current).filter(u=>u.startsWith(ORIGIN+'/p/')).length < rows.size || !current[ORIGIN+'/p/']) throw new Error('sitemap and project index disagree')
    for(const p of STATIC_PATHS) {
      const url = ORIGIN+p
      if (!sitemap.includes('<loc>'+url+'</loc>')) throw new Error('guide missing from sitemap: '+p)
      const html = await get(p)
      if (!html.includes('<link rel="canonical" href="'+url+'"')) throw new Error('canonical mismatch: '+p)
      current[url] = sha(html)
    }
    const urls=changedUrls(previous?.pages || {},current,!previous)
    report.known_pages=Object.keys(current).length
    if (!urls.length) { report.status='unchanged' }
    else {
      // IndexNow allows up to 10,000 URLs. Guard against accidentally announcing a mass deletion.
      if (urls.length > 2500 || (previous && Object.keys(current).length < Object.keys(previous.pages).length * .8)) throw new Error('unexpected URL change volume; review before submission')
      const response = await fetch(ENDPOINT, {
        method:'POST', headers:{'Content-Type':'application/json; charset=utf-8'},
        body:JSON.stringify({host:new URL(ORIGIN).host,key:KEY,keyLocation:ORIGIN+'/'+KEY+'.txt',urlList:urls}),
        signal:AbortSignal.timeout(25000), redirect:'error'
      })
      report.http_status=response.status
      report.submitted=urls.length
      report.urls=urls
      report.status=response.status===200?'accepted':response.status===202?'accepted_pending_validation':'rejected'
      if (response.status===200 || response.status===202) {
        await writeFile(statePath,JSON.stringify({schema:1,updated_at:now(),pages:current},null,1)+'\n')
      }
    }
  } catch(e) { report.status='error'; report.error=String(e?.message || e).slice(0,200) }
  await writeFile(reportPath, JSON.stringify(report,null,1)+'\n')
  return report
}
