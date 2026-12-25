// Korean names and introductions (editorial/korean/*.json) for records that have a photo but no Korean text:
// {schema: 1, records: [{target, original, name_ko, summary_ko, basis: [url]}]}. An editor writes them from what the
// record and its photo captions already say. A record's own Korean name stays, and so does its own Korean text unless
// that is only Wikidata's short description. An invalid file stops the build.
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { existsSync } from 'node:fs'

const ID = /^(Q\d+|SEOUL\d{3}|CAT-[0-9A-Z]{7}|REG-[A-Z]{2}-\d{4})$/

export function validateKorean(r) {
  const bad = []
  if (!ID.test(r?.target || '')) bad.push('target')
  if (typeof r?.name_ko !== 'string' || !r.name_ko.trim() || r.name_ko.length > 80) bad.push('name_ko')
  if (typeof r?.summary_ko !== 'string' || !/[가-힣]/.test(r.summary_ko) || r.summary_ko.length > 300) bad.push('summary_ko')
  if (!Array.isArray(r?.basis) || !r.basis.length || !r.basis.every((u) => /^https:\/\/\S+$/.test(u))) bad.push('basis')
  return bad
}

export async function loadKorean(dir) {
  const out = new Map()
  if (!dir || !existsSync(dir)) return out
  for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json')).sort()) {
    for (const r of JSON.parse(await readFile(path.join(dir, f), 'utf8')).records || []) {
      const bad = validateKorean(r)
      if (out.has(r.target)) bad.push('duplicate target')
      if (bad.length) throw Error(`${f} ${r?.target}: ${bad.join(', ')}`)
      out.set(r.target, r)
    }
  }
  return out
}

export function applyKorean(map, p) {
  const r = [p.id, p.qid, p.curated_id, ...(p.merged_ids || [])].map((id) => map.get(id)).find(Boolean)
  if (!r) return p
  const fs = p.field_sources = { ...(p.field_sources || {}) }
  if (!p.name_ko) { p.name_ko = r.name_ko; fs.name_ko = 'editorial' }
  if (!p.description_ko || /^wikidata/.test(fs.description_ko || '')) { p.description_ko = r.summary_ko; fs.description_ko = 'editorial' }
  return p
}
