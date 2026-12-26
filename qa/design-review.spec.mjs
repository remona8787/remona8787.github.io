// Design review (2026-12-26): one left edge on every page, and a photo the server refused once comes back.
import {test,expect} from './fixtures.mjs';
import {serveDataset} from './fixtures/site-data-routes.mjs';
import {readFileSync} from 'node:fs';
const png=readFileSync(new URL('../site-public-cleared/assets/icon-192.png',import.meta.url));
const left=(page,s)=>page.evaluate(s=>{const e=[...document.querySelectorAll(s)].find(e=>e.offsetWidth);if(e.tagName==='IMG')return e.getBoundingClientRect().left;const r=document.createRange();r.selectNodeContents(e);return r.getBoundingClientRect().left},s);
for(const width of [1280,1440,1920])test(`the logo and the title share one left edge, the sections sit in the same bar at ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:900});
 for(const hash of ['#home','#cities','#calendar','#explore','#data']){
  await page.goto('/'+hash);await page.locator('#view h1').first().waitFor();
  const [logo,nav,h1]=[await left(page,'.topbar-brand img'),await left(page,'.nav-link'),await left(page,'#view h1')];
  // Since the visitor pass (2026-12-26) the menu is centred in the bar and the home question is centred too.
  expect(nav,hash+' sections right of the logo').toBeGreaterThan(logo+100);if(hash!=='#home')expect(Math.abs(logo-h1),hash+' logo and title').toBeLessThanOrEqual(2);
  const bar=await page.locator('.topbar').boundingBox(),menu=await page.locator('.nav-link').first().boundingBox();expect(menu.y+menu.height,hash+' one bar').toBeLessThanOrEqual(bar.y+bar.height+1);
  const tools=await page.locator('.top-search').boundingBox(),last=await page.locator('.nav-link').last().boundingBox();expect(last.x+last.width,hash+' menu clear of the tools').toBeLessThan(tools.x);
 }
});
test('a photo refused once is asked for again and replaces its placeholder',async({page})=>{
 await serveDataset(page);let refuse=true;await page.route(/^https:\/\/(upload|thumb)\.wikimedia\.org\//,r=>refuse?r.fulfill({status:429}):r.fulfill({contentType:'image/png',body:png}));
 await page.goto('/#place/AR-kunsthaus-graz-bix');const frame=page.locator('#detailPhotos .dp-frame').first();await expect(frame.locator('.photo-failed')).toBeVisible();
 refuse=false;await expect(frame.locator('img[data-place-photo]')).toBeVisible({timeout:15000});await expect(frame.locator('.photo-failed')).toHaveCount(0);
});
