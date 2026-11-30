// pipeline/lib/entities.mjs retype: an editorial type edit is applied after buildProject (run.mjs pass 1), so the
// kind, years and status that follow from the type are derived again. Replays 2026-11-30 08:13: nine festivals edited
// to festival_program got the type but kept the kind "facility" and a facility's years.
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProject, retype } from '../pipeline/lib/entities.mjs'
import { applyToProject } from '../pipeline/lib/editorial.mjs'

const facts = (o) => ({ qid: null, name_en: null, name_ko: null, name_original: null, any_label: null, country_iso2: null, city: null, latitude: null, longitude: null, architects: [], creators: [], operators: [], founders: [], official_url: null, commons_category: null, images: [], p31: [], p31_labels: [], sitelinks: {}, inception: null, start: null, end: null, ...o })
const ctx = { year: 2026, today: '2026-11-30' }
const editType = (target, type) => ({ approvals: new Map(), hidden: new Map(), edits: new Map([[target, { fields: { project_type: type }, entries: [] }]]) })
const edited = (p, target, type) => { applyToProject(editType(target, type), p); if (p.type_source === 'editorial') retype(p); return p }

test('retype: a light-art work edited to festival_program is a festival with a festival\'s years', () => {
  const obs = [{ origin: 'wikidata_class', qid: 'Q26156861', class_types: [{ qid: 'Q1', project_type: 'light_art', publish: true }], sources: [] }]
  const p = buildProject(obs, facts({ qid: 'Q26156861', name_en: 'Amsterdam Light Festival', country_iso2: 'NL', city: 'Amsterdam', inception: 2012, recurring: true }), ctx)
  assert.deepEqual([p.project_type, p.kind, p.year_installed, p.year_operating_since], ['light_art', 'facility', 2012, null], 'before: a facility, installed in 2012')
  assert.equal(p.field_sources.year_installed, 'wikidata')
  edited(p, 'Q26156861', 'festival_program')
  assert.equal(p.kind, 'festival')
  assert.deepEqual([p.year_installed, p.year_operating_since], [null, 2012], 'held since 2012, not installed')
  assert.equal(p.field_sources.year_installed, undefined, 'the year it no longer has is not cited')
  assert.equal(p.field_sources.year_operating_since, 'wikidata')
  assert.deepEqual([p.status, p.status_source, p.field_sources.status], ['seasonal', 'wikidata', 'wikidata'], 'a recurring festival not on now is seasonal')
  assert.equal(p.field_sources.project_type, 'editorial')
})

test('retype: a festival edited to another type takes the kind its sources give; nothing changes without an edit', () => {
  const obs = [{ origin: 'wikidata_class', qid: 'Q2', class_types: [{ qid: 'Q1', project_type: 'festival_program', publish: true }], sources: [] }]
  const p = buildProject(obs, facts({ qid: 'Q2', name_en: 'Lights', p31_labels: ['light show'], inception: 2001 }), ctx)
  assert.deepEqual([p.kind, p.year_operating_since], ['festival', 2001])
  const before = JSON.stringify({ ...p, editorial: {} })
  edited(p, 'Q999', 'light_art')
  assert.equal(JSON.stringify(p), before, 'an edit of another record leaves this one as it was')
  edited(p, 'Q2', 'light_art')
  assert.deepEqual([p.kind, p.year_operating_since, p.year_installed], ['program', null, 2001], 'the P31 label "light show" makes it a program; the class item is the work, installed in 2001')
})

test('retype: a registry record keeps its own schedule; a record not built here is returned as it is', () => {
  const schedule = { kind: 'program', start_date: '2026-12-01', end_date: '2026-12-24', status: 'upcoming', status_source: 'curated' }
  const obs = [{ origin: 'curated', curated_id: 'REG-XX-0001', registry: true, name: { en: 'Winter Lights' }, country_iso2: 'KR', city: 'Seoul', project_type: 'light_art', schedule, sources: [{ id: 'curated:source', kind: 'official', url: 'https://example.org/w' }] }]
  const p = buildProject(obs, null, ctx)
  edited(p, 'REG-XX-0001', 'festival_program')
  assert.deepEqual([p.project_type, p.kind, p.start_date, p.status], ['festival_program', 'program', '2026-12-01', 'upcoming'])
  assert.equal(p.field_sources.start_date, 'curated:source')
  const other = { id: 'X', kind: 'facility', project_type: 'festival_program' }
  assert.equal(retype(other), other)
  assert.equal(other.kind, 'facility')
})
