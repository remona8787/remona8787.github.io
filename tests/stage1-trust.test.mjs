// Stage 1 (2026-12-22): one schedule per place, course texts without dates, and the home photo approval list.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { checkHomePhotos, approvedKeys, readHomePhotos } from '../scripts/home-photos.mjs'
import { loadEditorial, compileEditorial, imageBlocked } from '../pipeline/lib/editorial.mjs'
const C = createRequire(import.meta.url)('../site-public-cleared/core.js')
const dir = new URL('../site-public-cleared/', import.meta.url)
function app(now = '2026-12-22T03:00:00Z') {
  const RealDate = Date, at = RealDate.parse(now)
  class FakeDate extends RealDate { constructor(...a) { a.length ? super(...a) : super(at) } static now() { return at } }
  const node = () => ({ innerHTML: '', textContent: '', value: '', dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, focus() {}, querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, append() {} })
  const view = node(), saved = {}
  const context = { window: null, document: { title: '', documentElement: node(), querySelector: (s) => (s === '#view' ? view : ['#navigation', '#networkStatus', '#quickSearch', '#modal', '#toast'].includes(s) ? node() : null), querySelectorAll: () => [], addEventListener() {}, createElement: node, body: node() }, navigator: { onLine: true }, location: { hash: '', protocol: 'https:', href: 'https://example.com/' }, history: { replaceState() {} }, localStorage: { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v } }, setTimeout: () => 1, clearTimeout() {}, URL, URLSearchParams, Blob, Intl, Date: FakeDate, TextEncoder, console, crypto: globalThis.crypto, addEventListener() {}, AOLCore: { ...C, today: () => now.slice(0, 10) }, scrollTo() {}, AOL_MEDIA: [] }
  context.window = context; vm.createContext(context)
  for (const f of ['assets/seed.js', 'archive-taxonomy.js', 'i18n.js', 'catalog.js', 'search-state.js', 'art-photo-policy.js', 'app.js']) vm.runInContext(readFileSync(new URL(f, dir), 'utf8'), context, { filename: f })
  return { context, run: (s) => vm.runInContext(s, context), open(hash) { context.location.hash = hash; vm.runInContext('render()', context); return view.innerHTML } }
}
const edition = (o) => ({ id: 'e', title: '네 번째 전시', start: '2026-12-01', end: '2027-03-19', hours: '18:00–23:00', admission: 'free', source: 'https://example.org/now', checked_at: '2026-12-20', state: null, ...o })
const withEvents = (a, editions, project_id = 'SEOUL002') => { a.context.AOL_DATASET = { status: 'ok', events: { series: [{ project_id, name_ko: '행사', timezone: 'Asia/Seoul', editions }] } } }
const visit = (html) => html.slice(html.indexOf('<section class="visitor-visit">'), html.indexOf('visitor-visit-actions'))

test('a sourced running date leads the page; the unverified notice is gone and old dates are folded', () => {
  const a = app(); withEvents(a, [edition()])
  const v = visit(a.open('#place/SEOUL002')), past = v.indexOf('<details class="visit-past">')
  assert.ok(v.includes('2026-12-01 – 2027-03-19 · 18:00–23:00 · 무료'))
  assert.ok(!v.includes('운영 여부 확인 필요'))
  assert.ok(past > 0 && v.indexOf('2026-09-01 – 2026-11-30') > past || v.includes('<b><bdi>2026 아뜰리에 광화 세 번째 전시'))
})
test('values no source gives are left out, and a date without a source never counts', () => {
  const a = app(); withEvents(a, [edition({ hours: null, admission: null })])
  assert.ok(visit(a.open('#place/SEOUL002')).includes('<strong class="tnum">2026-12-01 – 2027-03-19</strong>'))
  const b = app(); withEvents(b, [edition({ source: null })])
  assert.ok(visit(b.open('#place/SEOUL002')).includes('운영 여부 확인 필요'))
})
test('once the last date is over the page asks to check again', () => {
  const a = app('2027-04-01T03:00:00Z'); withEvents(a, [edition()])
  const v = visit(a.open('#place/SEOUL002'))
  assert.ok(v.includes('운영 여부 확인 필요') && v.includes('지난 일정'))
})
test('the status follows the time zone of the event', () => {
  // 2026-12-31 20:00 UTC is 1 January in Seoul: an edition that ends on 31 December is over there.
  const a = app('2026-12-31T20:00:00Z'); withEvents(a, [edition({ end: '2026-12-31' })])
  assert.equal(a.run("scheduleOf(place('SEOUL002')).current.length"), 0)
})
test('course texts carry no dates or running claims, every stop exists and every time has its parts', () => {
  const a = app(), D = a.context.AOL_SEED, ids = new Set(D.places.map((p) => p.place_id))
  for (const c of D.curations) for (const s of [c.title, c.subtitle, c.description, c.tip]) assert.doesNotMatch(s, /\d+월|\d+일|운영 중|새 전시|현재/)
  for (const x of D.curation_places) {
    // A stop abroad is an archive record (AR-…), loaded with the index.
    assert.ok(ids.has(x.place_id) || /^AR-[A-Za-z0-9-]+$/.test(x.place_id)); assert.doesNotMatch(x.editor_comment, /\d+월|\d+일|운영 중|새 전시|현재/); assert.ok(x.view > 0)
    const last = !D.curation_places.some((y) => y.curation_id === x.curation_id && y.order > x.order)
    assert.equal(!!x.leg, !last); if (x.leg) assert.ok(x.leg.min % 5 === 0 && ['osm', 'estimate'].includes(x.leg.basis))
  }
  for (let i = 1; i <= 6; i++) assert.ok(D.curations.some((c) => c.curation_id === 'CUR00' + i), 'old course links keep working')
  assert.ok(a.open('#curation/CUR001').includes('약 2시간 (관람 1시간 + 이동 1시간)'))
})
test('home photos: only a named person can approve one, and nothing else reaches the home page', async () => {
  const entry = { project: 'X', file: 'a.jpg', status: 'approved', approved_by: '김지현', approved_at: '2026-12-22' }
  assert.deepEqual(checkHomePhotos({ photos: [entry] }), []); assert.deepEqual(approvedKeys({ photos: [entry, { ...entry, file: 'b.jpg', status: 'pending' }] }), ['X|a.jpg'])
  for (const by of ['', 'claude', 'ChatGPT']) assert.equal(checkHomePhotos({ photos: [{ ...entry, approved_by: by }] }).length, 1)
  await readHomePhotos()
  const a = app(), p = "{place_id:'AR-X'}", m = "{full_url:'https://upload.wikimedia.org/wikipedia/commons/a/aa/a.jpg'}"
  assert.equal(a.run(`homeApproved(${p},${m})`), false)
  a.context.AOL_HOME_PHOTOS = { approved: ['X|a.jpg'] }; assert.equal(a.run(`homeApproved(${p},${m})`), true)
})
test('the Big Roof: seats and banners are blocked, the lit roof is approved', async () => {
  const ed = compileEditorial(await loadEditorial(new URL('../editorial', import.meta.url).pathname))
  for (const n of ['03', '05', '09', '13', '15']) assert.ok(imageBlocked(ed, 'REG-KR-0049', `Busan Cinema Center at BIFF 2020 - ${n}.jpg`))
  assert.equal(ed.imageApprovals.get('REG-KR-0049|Busan Cinema Center.jpg'), true)
  assert.ok(readdirSync(new URL('../editorial/decisions', import.meta.url)).length > 0)
})
test('the licence of editorial texts is decided, and the help pages describe the member features the site has', async () => {
  const read = (f) => import('node:fs/promises').then((m) => m.readFile(new URL('../site-public-cleared/' + f, import.meta.url), 'utf8'))
  for (const f of ['i18n.js', 'catalog.js', 'about.html']) { const s = await read(f); assert.match(s, /CC BY 4\.0/); assert.doesNotMatch(s, /운영자 확정 필요/) }
  const support = await read('support.html'), del = await read('delete-account.html'), account = await read('account.js')
  assert.doesNotMatch(support + del, /로그인 기능이 없|회원 계정이 없/)
  for (const label of ['계정 및 서버 기록 삭제']) assert.ok(del.includes(label) && account.includes(label), 'the page names the real button')
  assert.ok(support.includes('비회원 기록 이관') && account.includes('비회원 기록 이관'))
})
