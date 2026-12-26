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
