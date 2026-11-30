// Face ID end to end: real Chrome WebAuthn (a virtual authenticator with user verification) talking to the
// real backend code (backend/Code.gs in Node) through TripAPI's local-only test transport. No Google, no real account.
const {chromium,expect}=require('@playwright/test');const assert=require('node:assert/strict');const {fixture}=require('./backend-fixture.cjs');
const base=process.env.TRIP_TEST_URL||'http://localhost:4174',origin=new URL(base).origin;
(async()=>{const f=fixture({origin}),browser=await chromium.launch({channel:process.env.PLAYWRIGHT_CHANNEL||'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const codeHash=id=>f.tables.Users.find(r=>r[0]===id)[5],audits=label=>f.tables.AuditLog.filter(r=>r.includes(label)).length;
 try{
  await page.exposeFunction('backendRpc',request=>JSON.parse(JSON.stringify(f.context.rpc(JSON.parse(JSON.stringify(request))))));
  await page.route('**/config.js*',r=>r.fulfill({contentType:'application/javascript',body:`window.TRIP_CONFIG={appsScriptUrl:'https://script.google.com/macros/s/TEST-ONLY/exec',allowPreview:true,frontendOrigin:${JSON.stringify(origin)}};`}));
  const cdp=await page.context().newCDPSession(page);await cdp.send('WebAuthn.enable');
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  await page.goto(base);await page.evaluate(()=>TripAPI.useTestTransport(r=>window.backendRpc(r)));
  const signInWithCode=async(id)=>{await page.locator(`[data-action=login][data-id=${id}]`).click();await page.locator('#login-form [name=code]').fill(f.codes[id]);await page.locator('#login-form [name=code]').press('Enter');await expect(page.locator('.trip-hero')).toBeVisible();};
  const signOut=async()=>{await page.locator('[data-page=profile]').first().click();await page.locator('[data-action=logout]').click();await expect(page.locator('.welcome')).toBeVisible();};
  // The welcome screen offers a passkey; no name is marked ready before this browser has used one.
  await expect(page.locator('[data-action=passkey-login]')).toBeVisible();await expect(page.locator('.passkey-ready')).toHaveCount(0);
  // Set up in My account after a normal sign-in.
  await signInWithCode('niyanth');await page.locator('[data-page=profile]').first().click();
  await page.locator('[data-action=passkey-add]').click();await expect(page.locator('.passkey-list li')).toHaveCount(1);await expect(page.locator('.passkey-list')).toContainText('this device');
  assert.match(codeHash('niyanth'),/\|k1\$[a-f0-9]+\$[a-f0-9]{64}\$[a-f0-9]{64}\$\d+\$/);assert.equal(audits('Set up Face ID sign-in'),1);
  for(const width of [390,320]){await page.setViewportSize({width,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'passkey settings overflow at '+width);}
  await page.locator('#toasts').evaluate(e=>e.replaceChildren());await page.locator('.passkey-row').screenshot({path:'tests/passkey-settings-mobile.png',animations:'disabled'});await page.setViewportSize({width:1280,height:900});
  // Tapping the name signs straight in with the passkey: no password dialog.
  await signOut();await expect(page.locator('[data-action=login][data-id=niyanth] .passkey-ready')).toBeVisible();await expect(page.locator('[data-action=login][data-id=sujay] .passkey-ready')).toHaveCount(0);
  await page.screenshot({path:'tests/passkey-welcome.png',animations:'disabled'});
  await page.locator('[data-action=login][data-id=niyanth]').click();await expect(page.locator('.trip-hero')).toBeVisible();await expect(page.locator('#modal')).not.toBeVisible();assert.equal(audits('Signed in with Face ID'),1);
  // The one-tap button finds the account from the passkey itself.
  await signOut();await page.locator('[data-action=passkey-login]').click();await expect(page.locator('.trip-hero')).toBeVisible();assert.equal(audits('Signed in with Face ID'),2);
  assert.equal(await page.evaluate(()=>document.querySelectorAll('iframe').length),0,'no Google bridge in the test transport');
  // A cancelled Face ID sheet falls back quietly to the password form.
  await signOut();await cdp.send('WebAuthn.setUserVerified',{authenticatorId,isUserVerified:false});
  await page.locator('[data-action=login][data-id=niyanth]').click();await expect(page.locator('#login-form')).toBeVisible();await expect(page.locator('#login-form .form-error')).toBeHidden();
  await expect(page.locator('[data-action=passkey-user]')).toBeVisible();await cdp.send('WebAuthn.setUserVerified',{authenticatorId,isUserVerified:true});
  await page.locator('[data-action=passkey-user]').click();await expect(page.locator('.trip-hero')).toBeVisible();await expect(page.locator('#modal')).not.toBeVisible();
  // Removing it stops it working; the device's leftover passkey is refused and forgotten.
  await page.locator('[data-page=profile]').first().click();await page.locator('[data-action=passkey-remove]').click();await expect(page.locator('.passkey-list')).toHaveCount(0);assert.doesNotMatch(codeHash('niyanth'),/k1\$/);
  await signOut();await expect(page.locator('.passkey-ready')).toHaveCount(0);
  await page.locator('[data-action=passkey-login]').click();await expect(page.locator('#toasts')).toContainText('no longer set up');await expect(page.locator('.welcome')).toBeVisible();
  // Set it up again, then the admin removes it for a lost phone.
  await signInWithCode('niyanth');await page.locator('[data-page=profile]').first().click();await page.locator('[data-action=passkey-add]').click();await expect(page.locator('.passkey-list li')).toHaveCount(1);
  await signOut();await signInWithCode('sujay');await page.locator('[data-page=admin]').first().click();
  const row=page.locator('.admin-access-row',{hasText:'Niyanth'});await expect(row).toContainText('Face ID on 1 device');
  await row.locator('[data-action=admin-clear-passkeys]').click();await expect(page.locator('#modal')).toContainText('password and PIN keep working');
  await page.locator('[data-action=admin-clear-passkeys-confirm]').click();await expect(page.locator('#toasts')).toContainText('Removed Face ID from 1 device for Niyanth');
  await expect(row.locator('[data-action=admin-clear-passkeys]')).toHaveCount(0);assert.doesNotMatch(codeHash('niyanth'),/k1\$/);
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'admin access overflow on phones');
  assert.deepEqual(errors,[]);console.log('PASS Face ID: set up in My account, tap a name or the one-tap button to sign in, cancel falls back to password, removal and admin clear stop it');
 }finally{await browser.close();}})().catch(e=>{console.error(e);process.exit(1);});
