// Live photo/info sync: matching precision, rights decisions, attribution and batching.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  nameVariants, hostVariants, buildPlaceQuery, parsePlaceQuery, fileFromFilePath, licenseAllowed, assessRights,
  fetchCommonsPages, syncLive, toMediaRow, DEFAULT_POLICY, WDQS_URL,
} from '../edge-functions/_shared/live-media.mjs'
import { wdqs, commonsPage, commonsResponse } from './fixtures/live-media-fixtures.mjs'

const places = [
  { place_id: 'SEOUL007', name_kr: '동대문디자인플라자(DDP) / 서울라이트', name_en: 'Dongdaemun Design Plaza (DDP) / Seoul Light' },
  { place_id: 'SEOUL031', name_kr: '문화역서울284', name_en: 'Culture Station Seoul 284' },
  { place_id: 'SEOUL040', name_kr: '광장', name_en: '' },
  { place_id: 'SEOUL041', name_kr: '없는 장소', name_en: 'Nowhere' },
]

test('name variants split composite names and drop parentheticals', () => {
  assert.deepEqual(nameVariants('동대문디자인플라자(DDP) / 서울라이트'), ['동대문디자인플라자(DDP) / 서울라이트', '동대문디자인플라자(DDP)', '동대문디자인플라자', '서울라이트'])
  assert.deepEqual(nameVariants(''), [])
})

test('query restricts to Seoul and escapes names', () => {
  const q = buildPlaceQuery([{ name_kr: '이름 "따옴표"\\', name_en: '' }])
  assert.match(q, /wdt:P131\* wd:Q8684/)
  assert.ok(q.includes('"이름 \\"따옴표\\"\\\\"@ko'))
})

test('exact unambiguous matches only; full name wins over variants', () => {
  const m = parsePlaceQuery(wdqs([
    ['동대문디자인플라자', 'ko', 'Q1000', 'DDP night.jpg', 'Point(127.0095 37.5665)'],
    ['서울라이트', 'ko', 'Q2000', 'Seoul Light.jpg'],
    ['문화역서울284', 'ko', 'Q3000', 'Old Seoul Station at night 01.JPG'],
    ['광장', 'ko', 'Q4001', 'A.jpg'],
    ['광장', 'ko', 'Q4002', 'B.jpg'],
  ]), places)
  assert.equal(m.get('SEOUL007').qid, 'Q1000')
  assert.deepEqual(m.get('SEOUL007').coord, { lat: 37.5665, lon: 127.0095 })
  assert.equal(m.get('SEOUL031').images[0], 'Old Seoul Station at night 01.JPG')
  assert.equal(m.has('SEOUL040'), false, 'two Seoul items share the name: never guess')
  assert.equal(m.has('SEOUL041'), false)
})

test('invalid WDQS payload is an error, not an empty result', () => {
  assert.throws(() => parsePlaceQuery({}, places), /invalid_wdqs_payload/)
})

test('Special:FilePath URLs decode to file names', () => {
  assert.equal(fileFromFilePath('http://commons.wikimedia.org/wiki/Special:FilePath/Seoul%20Museum%20of%20Art%20%28SeMA%29.jpg'), 'Seoul Museum of Art (SeMA).jpg')
  assert.equal(fileFromFilePath('http://example.org/x.jpg'), null)
})

test('license allowlist accepts free licenses incl. national ports, rejects NC/ND', () => {
  for (const l of ['CC BY 2.0', 'CC BY-SA 4.0', 'CC BY-SA 2.0 kr', 'CC0', 'Public domain']) assert.equal(licenseAllowed(l), true, l)
  for (const l of ['CC BY-NC 4.0', 'CC BY-ND 2.0', 'All rights reserved', '', 'CC BY 4.0 or restricted']) assert.equal(licenseAllowed(l), false, l)
})

test('rights: deletion tags block, Korean FoP follows policy, SVG excluded', () => {
  assert.equal(assessRights({ license: 'CC BY-SA 4.0', mime: 'image/jpeg', templates: ['Template:Delete'] }).ok, false)
  const kr = assessRights({ license: 'CC BY-SA 4.0', mime: 'image/jpeg', templates: ['Template:NoFoP-South Korea'] })
  assert.equal(kr.ok, true); assert.equal(kr.krFop, true)
  assert.equal(assessRights({ license: 'CC BY-SA 4.0', mime: 'image/jpeg', templates: ['Template:NoFoP-South Korea'] }, { ...DEFAULT_POLICY, krFopDisplay: false }).ok, false)
  assert.equal(assessRights({ license: 'CC0', mime: 'image/svg+xml' }).ok, false)
})

test('rights: a permission still pending at the Commons VRT blocks the file; a confirmed one does not', () => {
  const base = { license: 'CC BY-SA 4.0', mime: 'image/jpeg' }
  for (const t of ['Template:Permission pending', 'Template:Permission received', 'Template:OTRS pending', 'Template:OTRS received']) {
    assert.deepEqual(assessRights({ ...base, templates: [t] }).reasons, ['commons_deletion_or_permission_issue'], t)
  }
  // The pipeline's cached record lacks the template but keeps the dated category (Max Bill Platz, Zürich, 2026-12-23).
  const cat = assessRights({ ...base, categories: ['Buildings in Switzerland', 'Permission received as of 14 October 2026'] })
  assert.equal(cat.ok, false); assert.deepEqual(cat.reasons, ['commons_permission_pending'])
  assert.equal(assessRights({ ...base, categories: 'Architecture|Permission pending as of 2 December 2026' }).ok, false)
  assert.equal(assessRights({ ...base, categories: ['Items with VRTS permission confirmed', 'Files with PermissionTicket template but without P6305 SDC statement'] }).ok, true)
  assert.equal(assessRights({ ...base, templates: ['Template:PermissionTicket'] }).ok, true)
})

test('Commons metadata is fetched in batches of 50 and continuation merges templates', async () => {
  const files = Array.from({ length: 60 }, (_, i) => `F${i}.jpg`)
  const urls = []
  const fetchJSON = async url => {
    urls.push(url)
    const titles = new URL(url).searchParams.get('titles').split('|')
    const first = !new URL(url).searchParams.has('tlcontinue')
    const pages = titles.map(t => ({ title: t, ...(first ? commonsPage({}) : { templates: [{ ns: 10, title: 'Template:Delete' }] }) }))
    return first && titles.includes('File:F0.jpg') ? { continue: { tlcontinue: 'x', continue: '||' }, query: { pages } } : { query: { pages } }
  }
  const pages = await fetchCommonsPages(files, fetchJSON)
  assert.equal(pages.size, 60)
  assert.equal(urls.length, 3, 'two batches, one continuation')
  assert.ok(pages.get('F0.jpg').templates.includes('Template:Delete'), 'continued templates are merged')
  assert.ok(pages.get('F0.jpg').imageinfo, 'imageinfo kept across continuation')
})

test('full sync: attributed rows for cleared files, rejected files listed, WDQS called with POST', async () => {
  const calls = []
  const fetchJSON = async (url, init) => {
    calls.push({ url, init })
    if (url === WDQS_URL) return wdqs([
      ['동대문디자인플라자', 'ko', 'Q1000', 'DDP night.jpg', 'Point(127.0095 37.5665)', 'https://www.ddp.or.kr/'],
      ['문화역서울284', 'ko', 'Q3000', 'NC photo.jpg'],
    ])
    return commonsResponse({
      'DDP night.jpg': commonsPage({ artist: '<a href="//commons.wikimedia.org/wiki/User:Kim">Kim</a> &amp; Lee', license: 'CC BY-SA 4.0', date: '2019-05-04 19:20:11', templates: ['Template:NoFoP-South Korea'] }),
      'NC photo.jpg': commonsPage({ license: 'CC BY-NC 4.0' }),
    })
  }
  const r = await syncLive({ places, fetchJSON, now: '2026-10-12T00:00:00.000Z' })
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(r.stats.matched, 2)
  assert.equal(r.media.length, 1)
  const row = r.media[0]
  assert.equal(row.place_code, 'SEOUL007')
  assert.equal(row.creator, 'Kim & Lee')
  assert.equal(row.license_code, 'CC BY-SA 4.0')
  assert.equal(row.captured_at, '2019-05-04')
  assert.equal(row.source_url, 'https://commons.wikimedia.org/wiki/File:DDP_night.jpg')
  assert.equal(row.rights_basis, 'kr_copyright_act_35_2_display')
  assert.equal(row.clearance_status, 'cleared')
  assert.equal(r.info.SEOUL007.website, 'https://www.ddp.or.kr/')
  assert.deepEqual(r.stats.rejected.map(x => [x.file, x.reasons[0]]), [['NC photo.jpg', 'license_not_allowed']])
})

test('missing author falls back to a generic credit and source link', () => {
  const row = toMediaRow('SEOUL001', 'X.jpg', commonsPage({ artist: '' }), { qid: 'Q1', krFop: false, now: 'n' })
  assert.equal(row.creator, 'Wikimedia Commons 기여자')
  assert.equal(row.license_url, 'https://creativecommons.org/licenses/by-sa/4.0')
  assert.equal(row.rights_basis, null)
})

test('host-building variants strip installation suffixes only', () => {
  assert.deepEqual(hostVariants('롯데월드타워 미디어파사드'), ['롯데월드타워'])
  assert.deepEqual(hostVariants('Lotte World Tower Media Facade'), ['Lotte World Tower'])
  assert.deepEqual(hostVariants('서울로7017 야간조명'), ['서울로7017'])
  assert.deepEqual(hostVariants('리움미술관'), [])
  assert.deepEqual(hostVariants('LUUX(동아일보)'), [], 'parenthetical owners are not treated as hosts')
})

test('own name beats host building; host matches are labelled', async () => {
  const ps = [{ place_id: 'SEOUL018', name_kr: '롯데월드타워 미디어파사드', name_en: 'Lotte World Tower Media Facade' }]
  const m = parsePlaceQuery(wdqs([['롯데월드타워', 'ko', 'Q500', 'LWT.jpg']]), ps)
  assert.equal(m.get('SEOUL018').matchKind, 'host')
  const own = parsePlaceQuery(wdqs([['롯데월드타워', 'ko', 'Q500', 'LWT.jpg'], ['Lotte World Tower Media Facade', 'en', 'Q600', 'Facade.jpg']]), ps)
  assert.equal(own.get('SEOUL018').qid, 'Q600')
  assert.equal(own.get('SEOUL018').matchKind, 'exact')
  const r = await syncLive({ places: ps, now: 'n', fetchJSON: async url => url === WDQS_URL ? wdqs([['롯데월드타워', 'ko', 'Q500', 'LWT.jpg']]) : commonsResponse({ 'LWT.jpg': commonsPage({}) }) })
  assert.match(r.media[0].caption, /^프로젝트가 있는 건물\(롯데월드타워\)의 사진/)
  assert.equal(r.info.SEOUL018.matchKind, 'host')
})

test('explicit curated QIDs are queried and matched directly, before any name; host QIDs are labelled as the building', () => {
  const ps = [
    { place_id: 'SEOUL018', name_kr: '롯데월드타워 미디어파사드', name_en: 'Lotte World Tower Media Facade', wikidata: 'Q494895', wikidata_match: 'host' },
    { place_id: 'SEOUL043', name_kr: 'N서울타워', name_en: 'N Seoul Tower', wikidata: 'Q69134' },
    { place_id: 'SEOUL044', name_kr: '세빛섬', name_en: 'Some Sevit', wikidata: 'Q7451660' },
    { place_id: 'SEOUL001', name_kr: '아뜰리에 노들', name_en: 'Atelier Nodeul', wikidata: 'Q0 bogus' },
  ]
  const q = buildPlaceQuery(ps)
  assert.match(q, /VALUES \?item \{ wd:Q494895 wd:Q69134 wd:Q7451660 \}/)
  assert.ok(!q.includes('bogus'))
  assert.ok(!buildPlaceQuery([{ name_kr: '이름' }]).includes('VALUES ?item'), 'no QID branch without QIDs')
  const item = qid => ({ type: 'uri', value: 'http://www.wikidata.org/entity/' + qid })
  const json = {
    results: {
      bindings: [
        // Name rows (restricted to Seoul): a different item shares the host building's name.
        { name: { type: 'literal', value: '롯데월드타워', 'xml:lang': 'ko' }, item: item('Q500'), image: { type: 'uri', value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Other.jpg' } },
        { name: { type: 'literal', value: '세빛섬', 'xml:lang': 'ko' }, item: item('Q7451660') },
        { name: { type: 'literal', value: '아뜰리에 노들', 'xml:lang': 'ko' }, item: item('Q900') },
        // QID rows: no ?name, the item's Korean label.
        { item: item('Q494895'), label: { type: 'literal', value: '롯데월드타워', 'xml:lang': 'ko' }, image: { type: 'uri', value: 'http://commons.wikimedia.org/wiki/Special:FilePath/LWT.jpg' }, coord: { type: 'literal', value: 'Point(127.1025 37.5125)' } },
        { item: item('Q69134'), label: { type: 'literal', value: 'N서울타워', 'xml:lang': 'ko' }, image: { type: 'uri', value: 'http://commons.wikimedia.org/wiki/Special:FilePath/Tower.jpg' } },
      ],
    },
  }
  const m = parsePlaceQuery(json, ps)
  assert.deepEqual([m.get('SEOUL018').qid, m.get('SEOUL018').matchKind, m.get('SEOUL018').matchedName, m.get('SEOUL018').images], ['Q494895', 'host', '롯데월드타워', ['LWT.jpg']])
  assert.deepEqual(m.get('SEOUL018').coord, { lat: 37.5125, lon: 127.1025 })
  assert.deepEqual([m.get('SEOUL043').qid, m.get('SEOUL043').matchKind], ['Q69134', 'exact'])
  assert.deepEqual([m.get('SEOUL044').qid, m.get('SEOUL044').matchKind], ['Q7451660', 'exact'], 'its QID row is missing: the name match still works')
  assert.deepEqual([m.get('SEOUL001').qid, m.get('SEOUL001').matchKind], ['Q900', 'exact'], 'no valid QID: name matching')
})

// Replays 2026-12-05: 32 published images pointed at an old version of their file (…/commons/archive/…), because a
// continued response, paging through each file's older versions, replaced the current version's imageinfo.
const version = (file, ts) => ({ url: ts ? `https://upload.wikimedia.org/wikipedia/commons/archive/2/2c/${ts}%21${file}` : `https://upload.wikimedia.org/wikipedia/commons/2/2c/${file}`, mime: 'image/jpeg', extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } } })

test('Commons continuation: an older version never replaces the current one; templates still merge', async () => {
  const urls = []
  const fetchJSON = async url => {
    urls.push(url)
    const p = new URL(url).searchParams
    if (!p.has('tlcontinue')) return { continue: { iicontinue: 'Leda_02.jpg|20210424113311', tlcontinue: 'x', continue: '||' }, query: { pages: [
      { title: 'File:Leda 02.jpg', imageinfo: [version('Leda_02.jpg')], templates: [] },
      { title: 'File:Leda 03.jpg', imageinfo: [version('Leda_03.jpg')], templates: [] },
    ] } }
    return { query: { pages: [
      { title: 'File:Leda 02.jpg', imageinfo: [version('Leda_02.jpg', '20210424113311')], templates: [{ ns: 10, title: 'Template:Delete' }] },
      { title: 'File:Leda 03.jpg', templates: [] },
    ] } }
  }
  const pages = await fetchCommonsPages(['Leda 02.jpg', 'Leda 03.jpg'], fetchJSON)
  assert.equal(pages.get('Leda 02.jpg').imageinfo[0].url, 'https://upload.wikimedia.org/wikipedia/commons/2/2c/Leda_02.jpg')
  assert.ok(pages.get('Leda 02.jpg').templates.includes('Template:Delete'), 'the continued templates still merge')
  assert.equal(pages.get('Leda 02.jpg').templatesComplete, true)
  // Every file had its current version after the first response, so the second asked for templates only.
  assert.equal(urls.length, 2)
  assert.equal(new URL(urls[1]).searchParams.has('iicontinue'), false)
})

test('Commons continuation: once every file has its current version, older versions are not paged through', async () => {
  let calls = 0
  const fetchJSON = async () => {
    calls++
    // One title: the API offers the next older version with iistart; the template list is complete.
    return { continue: { iistart: '2017-07-20T20:17:46Z', continue: '||templates' }, query: { pages: [{ title: 'File:Blaak.jpg', imageinfo: [version('Blaak.jpg')], templates: [] }] } }
  }
  const pages = await fetchCommonsPages(['Blaak.jpg'], fetchJSON)
  assert.equal(calls, 1)
  assert.equal(pages.get('Blaak.jpg').imageinfo[0].url, 'https://upload.wikimedia.org/wikipedia/commons/2/2c/Blaak.jpg')
  assert.equal(pages.get('Blaak.jpg').templatesComplete, true)
})

test('Commons continuation: a file left out of a full response gets its current version from the next one', async () => {
  const urls = []
  const fetchJSON = async url => {
    urls.push(url)
    const p = new URL(url).searchParams
    if (!p.has('iicontinue')) return { continue: { iicontinue: 'B.jpg|20240101000000', continue: '||templates' }, query: { pages: [
      { title: 'File:A.jpg', imageinfo: [version('A.jpg')], templates: [] }, { title: 'File:B.jpg', templates: [] },
    ] } }
    return { query: { pages: [{ title: 'File:A.jpg' }, { title: 'File:B.jpg', imageinfo: [version('B.jpg')] }] } }
  }
  const pages = await fetchCommonsPages(['A.jpg', 'B.jpg'], fetchJSON)
  assert.equal(urls.length, 2)
  assert.equal(pages.get('B.jpg').imageinfo[0].url, 'https://upload.wikimedia.org/wikipedia/commons/2/2c/B.jpg')
  assert.equal(pages.get('A.jpg').imageinfo[0].url, 'https://upload.wikimedia.org/wikipedia/commons/2/2c/A.jpg')
})
