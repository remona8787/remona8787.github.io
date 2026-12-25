// The representative works (editorial/research, pipeline/lib/research.mjs): every value has a source, and the facts
// reach the public record with it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadResearch, applyResearch, validateResearch } from '../pipeline/lib/research.mjs'
import { publicRecord, buildIndex } from '../pipeline/lib/output.mjs'
import { fromRecord, fromIndex } from '../client/dataset-rows.mjs'

const map = await loadResearch(new URL('../editorial/research', import.meta.url).pathname)
const project = (o) => ({ project_type: 'light_art', country_iso2: 'FI', region: 'europe', city: 'Helsinki', record_origin: 'auto_collected', images: [], field_sources: {}, ...o })

test('the committed file holds fifty valid works', () => {
  assert.equal(map.size, 50)
  for (const r of map.values()) assert.deepEqual(validateResearch(r), [])
})

test('a value without a source, an unknown key or an unknown vocabulary term is refused', () => {
  const base = { target: 'Q1', sources: [{ url: 'https://a.example/', kind: 'news', publisher: 'A' }], credits: [], fields: {} }
  assert.deepEqual(validateResearch(base), [])
  assert.ok(validateResearch({ ...base, fields: { envelope_type: { value: 'concrete' } } }).length)
  assert.ok(validateResearch({ ...base, fields: { envelope_type: { value: 'marble', source: 1 } } }).length)
  assert.ok(validateResearch({ ...base, fields: { colour: { value: 'red', source: 1 } } }).length)
  assert.ok(validateResearch({ ...base, sources: [] }).length)
})

test('facts, credits and sources reach the public record and the app; known credits are not repeated', () => {
  const p = applyResearch(map, project({ id: 'Q108865330', qid: 'Q108865330', name_en: 'Oil Silo 468', sources: [{ id: 'wikidata', kind: 'wikidata', url: 'https://www.wikidata.org/wiki/Q108865330' }], credits: [{ role: 'media_artist', name: 'Lighting Design Collective', name_en: 'Lighting Design Collective' }] }))
  const r = publicRecord(p, { shard: '000', addedAt: '2026-12-24T00:00:00.000Z' })
  assert.equal(r.envelope_type, 'perforated_metal')
  assert.equal(r.name_ko, '사일로 468')
  assert.equal(r.credits.filter((c) => /Lighting Design Collective/.test(c.name_en || '')).length, 1)
  const cited = r.sources.find((s) => s.id === r.field_sources.envelope_type)
  assert.match(cited.url, /architizer/)
  const x = fromRecord(r)
  assert.equal(x.place.representative, true)
  assert.match(x.place.facade_composition, /2,012/)
  const [row] = fromIndex(buildIndex([r]))
  assert.equal(row.representative, true)
  // The index alone gives the coded facts, so the statistics do not depend on which records were opened.
  for (const k of ['installation_method', 'envelope_type', 'technologies', 'content_types', 'spatial_context']) assert.deepEqual(row[k] ?? null, x.place[k] ?? null, k)
  assert.equal(row.envelope_type, 'perforated_metal')
})

test('a work outside the file is unchanged', () => {
  const p = project({ id: 'Q5', qid: 'Q5', name_en: 'X', sources: [{ id: 'wikidata', kind: 'wikidata', url: 'https://www.wikidata.org/wiki/Q5' }], credits: [] })
  const r = publicRecord(applyResearch(map, p), { shard: '000', addedAt: '2026-12-24T00:00:00.000Z' })
  assert.equal('representative' in r, false)
  assert.equal(r.envelope_type, null)
  assert.equal('representative_rows' in buildIndex([r]), false)
  assert.equal('technical_rows' in buildIndex([r]), false)
})
