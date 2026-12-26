// Static guide pages for people who come from a search engine or a shared link (docs/SEARCH_ENGINES.md):
//  - city/<slug>/index.html: the Korean regions (17 divisions) and the world cities with enough records: what is on
//    now, the works with a photo, and the whole list, each linked to its project page;
//  - city/index.html: all of them;
//  - events/index.html: the festivals and exhibitions that are on or announced, from the dataset's events.json.
// Pure: only what the published dataset says, as of its own date (manifest generated_at), so the deploy id stays a
// function of the inputs. The pages are plain HTML; no script runs on them.
import T from '../site-public-cleared/archive-taxonomy.js'
import X from '../site-public-cleared/catalog.js'

/** Division key → Korean name; the key is the page's address. */
export const DIVISIONS = /** @type {const} */ ([['seoul', '서울'], ['busan', '부산'], ['daegu', '대구'], ['incheon', '인천'], ['gwangju', '광주'], ['daejeon', '대전'], ['ulsan', '울산'], ['sejong', '세종'], ['gyeonggi', '경기'], ['gangwon', '강원'], ['chungbuk', '충북'], ['chungnam', '충남'], ['jeonbuk', '전북'], ['jeonnam', '전남'], ['gyeongbuk', '경북'], ['gyeongnam', '경남'], ['jeju', '제주']])
const FACADE = ['media_facade', 'projection_mapping', 'media_wall', 'urban_screen']
/** A world city gets a page with this many records, or with this many that carry a photo. */
const MIN_ALL = 8, MIN_PHOTO = 3

/** @param {string} s */
export const slugOf = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss').replace(/ø/gi, 'o').replace(/ł/gi, 'l').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)
const dayText = (/** @type {string} */ d, /** @type {string} */ ref) => { const [y, m, n] = d.split('-').map(Number); return `${y === Number(ref.slice(0, 4)) ? '' : y + '년 '}${m}월 ${n}일` }

/** The editions that are on or announced on `day`, soonest end first; then the announced ones by their start. @param {any} events @param {string} day */
export function currentEvents(events, day) {
  const rows = []
  for (const s of Array.isArray(events?.series) ? events.series : []) for (const e of Array.isArray(s.editions) ? s.editions : []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e?.start || '') || !/^\d{4}-\d{2}-\d{2}$/.test(e?.end || '') || e.end < day || ['ended', 'unconfirmed'].includes(e.status) || ['cancelled', 'postponed'].includes(e.state)) continue
    rows.push({ s, e, on: e.start <= day })
  }
  return rows.sort((a, b) => a.on === b.on ? (a.on ? a.e.end.localeCompare(b.e.end) : a.e.start.localeCompare(b.e.start)) : a.on ? -1 : 1)
}

/**
 * @param {{places: any[], events: any, day: string|null, site: string, k: any}} o places: the index's places (with
 *   summary_ko and city_ko); k: the shell of scripts/prerender.mjs (E, J, HEAD, BAR, FOOT, img, figcaption, media)
 * @returns {{files: Map<string, string>, entries: {loc: string, lastmod: string|null}[]}}
 */
export function landingPages({ places, events, day, site, k }) {
  const { E, J, HEAD, BAR, FOOT, img, figcaption } = k
  /** @type {Map<string, string>} */ const files = new Map()
  /** @type {{loc: string, lastmod: string|null}[]} */ const entries = []
  const ids = new Map(places.map(p => [p.dataset_id, p])), now = day ? currentEvents(events, day) : []
  const typeLabel = (/** @type {any} */ p) => p.project_type ? T.label('project_type', p.project_type, 'ko') : ''
  const cityOf = (/** @type {any} */ p) => X.cityLabel(X.region(p).cityKey, 'ko')
  const mediaOf = (/** @type {any} */ p) => k.media(p)
  /** @type {{slug: string, label: string, country: string, kr: boolean, hash: string, items: any[], match: (s: any) => boolean}[]} */ const areas = []
  for (const [key, label] of DIVISIONS) {
    const items = places.filter(p => p.country_iso2 === 'KR' && p.kr_division === key)
    if (items.length) areas.push({ slug: key, label, country: '대한민국', kr: true, hash: key === 'seoul' ? '#city/' + encodeURIComponent('서울') : '#korea', items, match: s => s.country_iso2 === 'KR' && s.kr_division === key })
  }
  /** @type {Map<string, any[]>} */ const world = new Map()
  for (const p of places) if (p.country_iso2 && p.country_iso2 !== 'KR') { const c = X.region(p).cityKey; if (c) world.set(p.country_iso2 + '|' + c, [...(world.get(p.country_iso2 + '|' + c) || []), p]) }
  const used = new Set(areas.map(a => a.slug))
  for (const [key, items] of [...world].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    if (items.length < MIN_ALL && items.filter(p => mediaOf(p)).length < MIN_PHOTO) continue
    const city = key.slice(key.indexOf('|') + 1), slug = slugOf(X.cityLabel(city, 'en'))
    if (!slug || used.has(slug)) continue
    used.add(slug)
    areas.push({ slug, label: X.cityLabel(city, 'ko'), country: items[0].country, kr: false, hash: '#city/' + encodeURIComponent(city), items, match: s => s.country_iso2 === items[0].country_iso2 && X.cityLabel(X.cityKey(s.city || '', s.city_ko), 'ko') === X.cityLabel(city, 'ko') })
  }
  const page = (/** @type {{path: string, up: string, title: string, desc: string, eyebrow: string, h1: string, body: string, ld: any[], image?: string|null}} */ o) => {
    const url = `${site}/${o.path}`
    files.set(o.path + 'index.html', `<!doctype html><html lang="ko"><head>${HEAD(o.up)}<title>${E(o.title)} · 빛의 건축</title><meta name="description" content="${E(o.desc)}"><link rel="canonical" href="${E(url)}"><meta name="robots" content="index,follow,max-image-preview:large"><meta property="og:type" content="website"><meta property="og:site_name" content="빛의 건축"><meta property="og:locale" content="ko_KR"><meta property="og:title" content="${E(o.title)}"><meta property="og:description" content="${E(o.desc)}"><meta property="og:url" content="${E(url)}"><meta property="og:image" content="${E(o.image || site + '/assets/og-image.png')}"><meta name="twitter:card" content="summary_large_image"><script type="application/ld+json">${J({ '@context': 'https://schema.org', '@graph': o.ld })}</script></head><body>${BAR(o.up, o.up, '빛의 건축 홈')}<main class="legal project-page project-index landing" id="content"><article class="legal-article"><p class="eyebrow">${E(o.eyebrow)}</p><h1>${E(o.h1)}</h1>${o.body}</article></main>${FOOT(o.up)}</body></html>`)
    entries.push({ loc: url, lastmod: day })
  }
  const crumbs = (/** @type {[string, string][]} */ xs) => ({ '@type': 'BreadcrumbList', itemListElement: [['빛의 건축', ''], ...xs].map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${site}/${p}` })) })
  const place = (/** @type {any} */ p) => p.country_iso2 === 'KR' ? [cityOf(p), p.district && p.district !== cityOf(p) ? p.district : ''].filter(Boolean).join(' ') : cityOf(p)
  // ---- events
  const name = (/** @type {any} */ s) => s.name_ko || s.name_original || s.name_en || ''
  const eventRow = (/** @type {any} */ x, /** @type {string} */ up) => {
    const { s, e } = x, p = ids.get(s.project_id), label = E(name(s)), edition = /[가-힣]/.test(e.title || '') && e.title !== name(s) ? e.title : '', head = s.country_iso2 === 'KR' ? DIVISIONS.find(d => d[0] === s.kr_division)?.[1] || '' : T.countryName(s.country_iso2, 'ko'), city = X.cityLabel(X.cityKey(s.city || '', s.city_ko), 'ko'), where = [head, city && !city.startsWith(head || ' ') && head !== city ? city : ''].filter(Boolean).join(' · ')
    return `<li><b>${p ? `<a href="${up}p/${encodeURIComponent(p.dataset_id)}/">${label}</a>` : label}</b> <span>${E([edition, where, `${dayText(e.start, day || e.start)} – ${dayText(e.end, day || e.end)}`, e.admission === 'free' ? '무료' : ''].filter(Boolean).join(' · '))}</span>${e.source ? ` <a href="${E(e.source)}" rel="noopener" target="_blank">일정 출처</a>` : ''}</li>`
  }
  const eventLd = (/** @type {any} */ x) => ({ '@type': x.s.kind === 'exhibition' ? 'ExhibitionEvent' : 'Festival', name: name(x.s), startDate: x.e.start, endDate: x.e.end, eventStatus: 'https://schema.org/EventScheduled', location: { '@type': 'Place', name: x.e.venue || x.s.city_ko || x.s.city || name(x.s), address: { '@type': 'PostalAddress', addressCountry: x.s.country_iso2, addressLocality: x.s.city_ko || x.s.city || undefined } }, ...(x.e.admission === 'free' ? { isAccessibleForFree: true } : {}), url: ids.has(x.s.project_id) ? `${site}/p/${encodeURIComponent(x.s.project_id)}/` : `${site}/events/` })
  if (now.length && day) {
    const on = now.filter(x => x.on), soon = now.filter(x => !x.on), kr = on.filter(x => x.s.country_iso2 === 'KR'), abroad = on.filter(x => x.s.country_iso2 !== 'KR'), list = (/** @type {any[]} */ xs) => `<ul class="project-events">${xs.map(x => eventRow(x, '../')).join('')}</ul>`
    page({
      path: 'events/', up: '../', title: '지금 열리는 빛 축제와 미디어아트 전시 일정', eyebrow: '축제·일정', h1: '지금 열리는 빛 축제와 미디어아트',
      desc: `국내외 빛 축제, 미디어파사드, 미디어아트 전시 일정. ${dayText(day, day)} 기준 진행 중 ${on.length}건, 예정 ${soon.length}건을 출처와 함께 모았어요.`,
      body: `<p class="lead">${E(dayText(day, '0000'))} 기준으로 진행 중 ${on.length}건, 예정 ${soon.length}건이에요. 끝나는 날이 가까운 순서예요. 일정은 바뀔 수 있으니 방문 전에 공식 안내를 확인하세요.</p><p class="project-actions"><a class="button" href="../#calendar">지역과 기간으로 골라 보기</a></p>`
        + (kr.length ? `<h2>국내에서 진행 중</h2>${list(kr)}` : '') + (abroad.length ? `<h2>해외에서 진행 중</h2>${list(abroad)}` : '') + (soon.length ? `<h2>곧 열려요</h2>${list(soon)}` : ''),
      ld: [crumbs([['지금 열리는 빛 축제', 'events/']]), ...now.map(eventLd)],
    })
  }
  // ---- cities
  const ready = (/** @type {any} */ p) => (mediaOf(p) ? 2 : 0) + (p.summary_ko ? 1 : 0)
  for (const a of areas) {
    const items = [...a.items].sort((x, y) => ready(y) - ready(x) || x.name_kr.localeCompare(y.name_kr, 'ko')), shown = items.filter(p => mediaOf(p)).slice(0, 12), here = now.filter(x => a.match(x.s))
    const counts = new Map(); for (const p of items) if (p.project_type && p.project_type !== 'other') counts.set(p.project_type, (counts.get(p.project_type) || 0) + 1)
    const types = [...counts].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([t]) => T.label('project_type', t, 'ko')), facades = items.filter(p => FACADE.includes(p.project_type)).length
    const what = a.kr ? (facades ? '미디어파사드와 빛 축제' : '빛 축제와 야간 작품') : `빛 예술 여행`
    const list = [...a.items].sort((x, y) => x.name_kr.localeCompare(y.name_kr, 'ko')), lead = shown[0] ? mediaOf(shown[0]) : null
    page({
      path: `city/${a.slug}/`, up: '../../', title: `${a.label} ${what} ${items.length}곳`, eyebrow: a.kr ? '국내 도시와 지역' : a.country, h1: `${a.label} ${what}`,
      desc: `${a.label}에서 볼 수 있는 ${types.join(', ') || '빛 작품'} 등 ${items.length}곳${here.length ? `과 진행·예정 행사 ${here.length}건` : ''}을 위치, 소개, 출처와 함께 모았어요.`,
      image: lead ? k.near(lead, 1200)[1] : null,
      body: `<p class="lead">${E(a.label)}의 ${E(types.join(', ') || '빛 작품')} 등 ${items.length}곳을 기록했어요.${a.kr ? '' : ' 작품은 철거되거나 바뀔 수 있어요.'} 방문 전에 공식 안내를 확인하세요.</p><p class="project-actions"><a class="button" href="../../${a.hash}">지도와 함께 보기</a><a href="../">다른 도시</a></p>`
        + (here.length ? `<h2>지금 열리거나 곧 열려요</h2><ul class="project-events">${here.map(x => eventRow(x, '../../')).join('')}</ul>` : '')
        + (shown.length ? `<h2>사진으로 보는 ${E(a.label)}</h2><ul class="project-gallery">${shown.map((p, i) => { const m = mediaOf(p); return `<li><figure><a href="../../p/${encodeURIComponent(p.dataset_id)}/">${img(m, p.name_kr, '(min-width: 832px) 380px, calc(100vw - 32px)', i === 0)}</a>${figcaption(m)}</figure><h3><a href="../../p/${encodeURIComponent(p.dataset_id)}/">${E(p.name_kr)}</a></h3>${p.summary_ko ? `<p>${E(p.summary_ko)}</p>` : ''}</li>` }).join('')}</ul>` : '')
        + `<h2>전체 ${items.length}곳</h2><div class="project-group"><ul>${list.map(p => `<li><a href="../../p/${encodeURIComponent(p.dataset_id)}/">${E(p.name_kr)}</a> <span>${E([a.kr ? place(p) : '', typeLabel(p)].filter((v, i, r) => v && r.indexOf(v) === i).join(' · '))}</span></li>`).join('')}</ul></div>`,
      ld: [crumbs([['도시별로 보기', 'city/'], [a.label, `city/${a.slug}/`]]), { '@type': 'ItemList', name: `${a.label} ${what}`, numberOfItems: items.length, itemListElement: items.slice(0, 30).map((p, i) => ({ '@type': 'ListItem', position: i + 1, name: p.name_kr, url: `${site}/p/${encodeURIComponent(p.dataset_id)}/` })) }, ...here.map(eventLd)],
    })
  }
  if (areas.length) {
    const li = (/** @type {any} */ a) => `<li><a href="./${a.slug}/">${E(a.label)}</a> <span>${E(a.kr ? `${a.items.length}곳` : `${a.country} · ${a.items.length}곳`)}</span></li>`, kr = areas.filter(a => a.kr), abroad = areas.filter(a => !a.kr)
    page({
      path: 'city/', up: '../', title: '도시별 미디어파사드와 빛 축제', eyebrow: '도시 여행', h1: '도시별로 보기', desc: `국내 ${kr.length}개 지역과 해외 ${abroad.length}개 도시의 미디어파사드, 라이트아트, 빛 축제를 도시별로 모았어요.`,
      body: `<p class="lead">가고 싶은 도시의 빛을 골라 보세요.</p><p class="project-actions"><a class="button" href="../#cities">사진으로 고르기</a>${files.has('events/index.html') ? '<a href="../events/">지금 열리는 빛 축제</a>' : ''}</p>` + (kr.length ? `<h2>국내</h2><div class="project-group"><ul>${kr.map(li).join('')}</ul></div>` : '') + (abroad.length ? `<h2>해외</h2><div class="project-group"><ul>${abroad.map(li).join('')}</ul></div>` : ''),
      ld: [crumbs([['도시별로 보기', 'city/']])],
    })
  }
  return { files, entries, areas: new Map(areas.flatMap(a => a.items.map(p => /** @type {[string, {slug: string, label: string}]} */ ([p.dataset_id, { slug: a.slug, label: a.label }])))) }
}
