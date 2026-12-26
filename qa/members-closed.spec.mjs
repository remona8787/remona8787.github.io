// First public opening (config.js MEMBERS: false): no way in to sign-up, community or researcher screens; a member who
// already has an account can still sign in to read or delete it.
import {test,expect} from './fixtures.mjs';
import {serveDataset,serveImages} from './fixtures/site-data-routes.mjs';
test('closed member features leave no link, and the account screen offers sign-in only',async({page})=>{
 await serveDataset(page);await serveImages(page);
 const failed=[];page.on('pageerror',e=>failed.push(String(e)));
 for(const h of ['home','explore','place/SEOUL006','data','my','settings','saved']){
  await page.goto('/#'+h);await expect(page.locator('#view h1').first()).toBeVisible();await page.waitForLoadState('networkidle');
  await expect(page.locator('a[href="#account"],a[href^="#community"],a[href^="#research-apply"]'),h).toHaveCount(0);
 }
 await expect(page.locator('#researchMember')).toHaveCount(0);
 await page.goto('/#account');await expect(page.locator('#view h1')).toBeVisible();
 await expect(page.locator('button[value=signUp],input[name=consent]')).toHaveCount(0);
 await page.goto('/#community');await expect(page.locator('[data-platform="not-configured"]')).toBeVisible();
 expect(failed).toEqual([]);
});
