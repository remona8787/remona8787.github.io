'use strict';
// The visitor pass (2026-12-26): the popular search words, the cards for events, and the photo rule on the home page.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.join(__dirname,'..'),read=f=>fs.readFileSync(path.join(root,f),'utf8');
const app=read('site-public-cleared/app.js'),css=read('site-public-cleared/styles.css');
test('the home page asks one question, with a labelled search form',()=>{
 assert.match(app,/id="homeSearch"[^>]*hero-search|hero-search"[^>]*id="homeSearch"/);
 assert.equal((app.match(/\$\('#homeSearch'\)/g)||[]).length,1);
 assert.match(app,/const HOT_WORDS=/);
});
test('an event card without a photo shows its date, never another place’s photo',()=>{
 assert.match(app,/function eventPhoto\(/);assert.match(app,/event-blank/);
});
test('the home data names the projects of running events, with the photo a person approved',async()=>{
 const {buildHome}=await import('../pipeline/lib/output.mjs');
 const src=buildHome.toString();
 assert.match(src,/eventProjects/);assert.match(read('pipeline/run.mjs'),/eventProjects: \[\.\.\.homeNow, \.\.\.events\.series/);
});
test('moving slides stop for people who ask for less motion',()=>{
 assert.match(css,/prefers-reduced-motion:reduce\)\{\.hero-slide\{transition:none\}/);
});
test('each slide is written at its own place, so the photos do not fly apart when the page renders',()=>{
 assert.match(app,/style="--o:\$\{i>n\/2\?i-n:i\}"/);
});
test('programmes of one place at the same time share a card, and course cards never repeat a photo',()=>{
 assert.match(app,/function mergeEvents\(list\)/);assert.match(app,/courseLead\(x\)===c\.curation_id/);assert.match(app,/ev\.noHours/);
});
test('a map search gets an address or a place name, without the notes around it',()=>{
 const body=app.match(/function mapQuery\(p\)\{.*\n/)[0],q=new Function('coordsOf','placeLine','nm',body+'return mapQuery')(()=>null,()=>'서울',()=>'이름');
 for(const [a,b] of [['세종문화회관 외벽 미디어파사드, 서울특별시 종로구 세종대로 175','서울특별시 종로구 세종대로 175'],['서울특별시 중구 을지로 281 동대문디자인플라자(DDP)','서울특별시 중구 을지로 281'],['서울특별시 노원구 노원로13길 56 과학관','서울특별시 노원구 노원로13길 56'],['오간수교(동대문역 8번 출구), 서울특별시 종로구 종로6가','오간수교'],['청계천 광교갤러리 일대, 서울특별시 중구 남대문로1가','청계천 광교갤러리'],['부산광역시 수영구 민락동 110-19','부산광역시 수영구 민락동 110-19'],['경기도 가평군 상면 수목원로 432','경기도 가평군 상면 수목원로 432'],['','서울 이름']])assert.equal(q({address:a}),b);
});
test('the Ogansugyo autumn show ends where its page says it stopped, and the winter show follows',()=>{
 const r=JSON.parse(read('editorial/registry/korea.json')).records.find(x=>x.id==='REG-KR-0903');
 assert.equal(r.editions.find(x=>x.id==='2026-2').end,'2026-10-19');assert.equal(r.editions.find(x=>x.id==='2026-winter').end,'2027-02-28');
});
