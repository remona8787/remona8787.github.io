// Design review (2026-12-26): one left edge on every page, and a photo the server refused once comes back.
import {test,expect} from './fixtures.mjs';
import {serveDataset} from './fixtures/site-data-routes.mjs';
import {readFileSync} from 'node:fs';
const png=readFileSync(new URL('../site-public-cleared/assets/icon-192.png',import.meta.url));
const left=(page,s)=>page.evaluate(s=>{const e=[...document.querySelectorAll(s)].find(e=>e.offsetWidth);if(e.tagName==='IMG')return e.getBoundingClientRect().left;const r=document.createRange();r.selectNodeContents(e);return r.getBoundingClientRect().left},s);
for(const width of [1280,1440,1920])test(`the logo, the sections and the title share one left edge at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});
 for(const hash of ['#home','#cities','#calendar','#explore','#data']){
  await page.goto('/'+hash);await page.locator('#view h1').first().waitFor();
  const [logo,nav,h1]=[await left(page,'.topbar-brand img'),await left(page,'.nav-link'),await left(page,'#view h1')];
  expect(Math.abs(logo-nav),hash+' logo and sections').toBeLessThanOrEqual(2);expect(Math.abs(logo-h1),hash+' logo and title').toBeLessThanOrEqual(2);
 }
});
test('a photo refused once is asked for again and replaces its placeholder',async({page})=>{
 await serveDataset(page);let refuse=true;await page.route(/^https:\/\/(upload|thumb)\.wikimedia\.org\//,r=>refuse?r.fulfill({status:429}):r.fulfill({contentType:'image/png',body:png}));
 await page.goto('/#place/AR-kunsthaus-graz-bix');const frame=page.locator('#detailPhotos .dp-frame').first();await expect(frame.locator('.photo-failed')).toBeVisible();
 refuse=false;await expect(frame.locator('img[data-place-photo]')).toBeVisible({timeout:15000});await expect(frame.locator('.photo-failed')).toHaveCount(0);
});
