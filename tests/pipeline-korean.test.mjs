// Korean names and introductions for records with a photo (editorial/korean, pipeline/lib/korean.mjs), and the index
// list of the records that are ready to read (complete_rows).
import test from 'node:test'
import assert from 'node:assert/strict'
import { loadKorean, applyKorean, validateKorean } from '../pipeline/lib/korean.mjs'
import { fromIndex } from '../client/dataset-rows.mjs'

const map = await loadKorean(new URL('../editorial/korean', import.meta.url).pathname)

test('the committed Korean texts are valid, short and written in one style', () => {
  assert.ok(map.size >= 290)
  for (const r of map.values()) {
    assert.deepEqual(validateKorean(r), [])
    assert.match(r.summary_ko, /다\.$/, r.target)
  }
})

test('a record keeps its own Korean name and text; only a missing one or a bare Wikidata description is filled', () => {
  const [[id, r]] = map
  const empty = applyKorean(map, { id, field_sources: {} })
  assert.equal(empty.name_ko, r.name_ko)
  assert.equal(empty.description_ko, r.summary_ko)
  assert.equal(empty.field_sources.description_ko, 'editorial')
  const own = applyKorean(map, { id, name_ko: '가', description_ko: '나', field_sources: { description_ko: 'wikipedia:ko' } })
  assert.deepEqual([own.name_ko, own.description_ko], ['가', '나'])
  assert.equal(applyKorean(map, { id, description_ko: '축제', field_sources: { description_ko: 'wikidata' } }).description_ko, r.summary_ko)
  assert.deepEqual(applyKorean(map, { id: 'Q0' }), { id: 'Q0' })
})

test('complete_rows marks the places the app shows first', () => {
  const row = (id) => [id, '이름', 'Name', 'KR', 'Seoul']
  const ps = fromIndex({ fields: ['id', 'name_ko', 'name_en', 'country_iso2', 'city'], complete_rows: [1], rows: [row('Q11'), row('Q12')] })
  assert.deepEqual(ps.map((p) => p.complete === true), [false, true])
})
