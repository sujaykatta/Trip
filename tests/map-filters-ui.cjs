const {chromium,expect}=require('@playwright/test');
const assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.route('**/config.js*',r=>r.fulfill({contentType:'application/javascript',body:"window.TRIP_CONFIG={appsScriptUrl:'',allowPreview:true};"}));
  await page.goto(process.env.TRIP_TEST_URL||'http://localhost:4174');
  await page.getByRole('button',{name:'Take a look around'}).click();
  await page.locator('.trip-hero').waitFor();
  await page.evaluate(()=>{
   data.settings.startDate='2026-12-17';data.settings.endDate='2026-12-27';
   const doc=(id,title,category,status)=>({id,title,category,kind:'activity',date:'2026-12-18',url:'',notes:JSON.stringify({format:'trip-plan-v1',status,location:'Ho Chi Minh City',time:'11:00',endDate:category===HOTEL_CATEGORY?'2026-12-19':'',zone:'+07:00'})});
   data.documents=[doc('a','Cafe Apartments confirmed',PLAN_CATEGORY,'confirmed'),doc('b','Pink Church tentative',PLAN_CATEGORY,'tentative'),doc('c','Confirmed city hotel',HOTEL_CATEGORY,'confirmed'),doc('d','Shortlisted city hotel',HOTEL_CATEGORY,'shortlist')];
   mapDate='2026-12-18';mapPlace='SGN';
  });
  await page.locator('[data-page=map]').first().click();
  await expect(page.getByRole('tab',{name:'Places',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.locator('#map-details-panel')).toContainText('Pink Church tentative');
  await expect(page.locator('#map-details-panel')).not.toContainText('city hotel');
  await page.locator('.map-location-pills').getByRole('button',{name:'Ho Chi Minh City',exact:true}).click();
  await expect(page.locator('.visit-map-marker')).toHaveCount(2);
  await page.getByRole('checkbox',{name:'Hide tentative',exact:true}).click();
  await expect(page.locator('#map-details-panel')).toContainText('Cafe Apartments confirmed');
  await expect(page.locator('#map-details-panel')).not.toContainText('Pink Church tentative');
  await expect(page.locator('.visit-map-marker')).toHaveCount(1);
  await page.getByRole('tab',{name:'Hotels',exact:true}).click();
  await expect(page.locator('#map-details-panel')).toContainText('Confirmed city hotel');
  await expect(page.locator('#map-details-panel')).not.toContainText('Shortlisted city hotel');
  await expect(page.locator('#map-details-panel')).not.toContainText('Cafe Apartments');
  await page.getByRole('checkbox',{name:'Hide tentative',exact:true}).click();
  await expect(page.locator('#map-details-panel')).toContainText('Shortlisted city hotel');
  await page.getByRole('checkbox',{name:'Hide tentative',exact:true}).click();
  await page.locator('[data-action=map-day][data-id="2026-12-19"]').click();
  await expect(page.getByRole('checkbox',{name:'Hide tentative',exact:true})).toHaveAttribute('aria-checked','true');
  await expect(page.getByRole('tab',{name:'Hotels',exact:true})).toHaveAttribute('aria-selected','true');
  await page.locator('[data-action=map-day][data-id="2026-12-18"]').click();
  await page.getByRole('tab',{name:'Places',exact:true}).click();
  await page.evaluate(()=>{data.documents=data.documents.filter(d=>d.id!=='a');render();});
  await expect(page.locator('#map-details-panel')).toContainText('No confirmed places here');
  await page.getByRole('checkbox',{name:'Hide tentative',exact:true}).click();
  await expect(page.locator('#map-details-panel')).toContainText('Pink Church tentative');
  await page.locator('#toasts').evaluate(e=>e.replaceChildren());
  await page.screenshot({path:'tests/map-filters-desktop.png',fullPage:true,animations:'disabled'});
  for(const width of [390,320]){
   await page.setViewportSize({width,height:844});
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow at '+width);
   await page.getByRole('tab',{name:'Hotels',exact:true}).click();
   await expect(page.locator('#map-details-panel')).toContainText('Shortlisted city hotel');
   if(width===390)await page.screenshot({path:'tests/map-filters-mobile.png',fullPage:true,animations:'disabled'});
  }
  assert.deepEqual(errors,[]);console.log('PASS map tabs, tentative filtering, pins, empty state, persistence and phone layout');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
