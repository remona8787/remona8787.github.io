// Community is a top-level section (v2.0 brief PART A §5) wherever the site has its member backend: the sixth phone tab
// and a sidebar entry after 세계, active on its pages. Without a backend the v1.0 menu stays as it was
// (qa/v18.spec.mjs: seven entries). A stand-in Supabase (page.route) answers; nothing reaches a real server.
import {test,expect} from './fixtures.mjs';

const URL_='https://nav-test.supabase.co',KEY='sb_publishable_navtest';
async function wire(page){
 await page.route('**/config.js',r=>r.request().url().includes('/admin/')?r.fallback():r.fulfill({contentType:'text/javascript',body:`window.AOL_CONFIG=Object.assign(window.AOL_CONFIG||{},{SUPABASE_URL:${JSON.stringify(URL_)},SUPABASE_PUBLISHABLE_KEY:${JSON.stringify(KEY)},PUBLIC_URL:location.origin});`}));
 await page.route(URL_+'/**',r=>r.fulfill({contentType:'application/json',body:new URL(r.request().url()).pathname.startsWith('/rest/')?'[]':'{}'}));
}

for(const [name,viewport] of [['phone',{width:390,height:844}],['desktop',{width:1440,height:900}]]){
 test(`${name}: with members open, Community is in the 더보기 menu and opens`,async({page})=>{
  await page.setViewportSize(viewport);await wire(page);
  await page.goto('/#home');
  // The main menu keeps its five sections; the community is listed once, in the 더보기 menu.
  await expect(page.locator('#navigation a[href="#community"]')).toHaveCount(0);
  const link=page.locator('#moreMenu a[href="#community"]');
  await expect(link).toHaveCount(1);
  await page.goto('/#community');
  await expect(page.locator('#view h1')).toHaveText('커뮤니티');
  await expect(page.locator('[data-platform="not-configured"]')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
 });
}
