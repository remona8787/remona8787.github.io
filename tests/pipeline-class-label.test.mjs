// pipeline/lib/wikidata.mjs discoverClasses: a verified class whose English label changed is still published from when
// its English description is the one recorded at verification (config "description"). Replays 2026-12-01: Q47616
// "incandescent light bulb" was relabelled "la bombilla", its route stopped, and two works made from light bulbs
// (Q5374168, Q133097394) left the site after three runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { discoverClasses } from '../pipeline/lib/wikidata.mjs'

const BULB = 'electric light bulb with a resistively heated wire filament'
const entity = (id, en, description) => ({ id, labels: { en: { value: en } }, descriptions: description ? { en: { value: description } } : {} })
const client = (entities) => ({ json: async () => ({ entities }) })
const config = (extra = {}) => ({ classes: [{ qid: 'Q47616', route: 'material', label: 'incandescent light bulb', description: BULB, verified: true, include: true, project_type: 'light_art', ...extra }] })
const one = async (live, extra) => (await discoverClasses(client({ Q47616: live }), config(extra), { counts: false })).classes[0]

test('class label: a changed label with the verified description is still published from, with a warning', async () => {
  const c = await one(entity('Q47616', 'la bombilla', BULB))
  assert.equal(c.label_matches, false, 'the label change is still reported')
  assert.deepEqual([c.publish, c.publish_korea], [true, true])
  assert.deepEqual(c.reasons, [])
  assert.deepEqual(c.warnings, ['live_label_differs_description_matches'])
})

test('class label: a changed label and a changed description stop the class, as do a missing description or none recorded', async () => {
  for (const [live, extra, why] of [
    [entity('Q47616', 'la bombilla', 'Spanish municipality'), {}, 'description changed'],
    [entity('Q47616', 'la bombilla', null), {}, 'no live description'],
    [entity('Q47616', 'la bombilla', BULB), { description: undefined }, 'no description recorded'],
  ]) {
    const c = await one(live, extra)
    assert.equal(c.publish, false, why)
    assert.deepEqual(c.reasons, ['live_label_differs'], why)
    assert.equal(c.warnings, undefined, why)
  }
})

test('class label: a matching label needs no description; a redirect stops the class whatever its description', async () => {
  const ok = await one(entity('Q47616', 'Incandescent  light bulb', 'something else'))
  assert.deepEqual([ok.label_matches, ok.publish, ok.warnings], [true, true, undefined])
  const moved = await one(entity('Q999', 'la bombilla', BULB))
  assert.equal(moved.publish, false)
  assert.ok(moved.reasons.includes('redirects_to_Q999'))
})
