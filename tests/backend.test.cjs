const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
const {fixture,authenticator}=require('./backend-fixture.cjs');
test('every protected endpoint rejects missing or forged sessions',()=>{const f=fixture();for(const action of ['load','download','saveExpense','saveDocument','saveFlight','saveSettings','recordSettlement','recordReceivedSettlement','logout'])assert.equal(f.request('0'.repeat(64),action).ok,false);});
test('recipient records received money once and cannot confirm transfers to other accounts',()=>{const f=fixture(),recipient=f.login('sujay'),member=f.login('pujitha'),p={fromId:'niyanth',toId:'sujay',amount:'1000',date:'2026-11-12',notes:'Received'},requestId=crypto.randomUUID();assert.equal(f.request(member,'recordReceivedSettlement',p).ok,false);const r=f.request(recipient,'recordReceivedSettlement',p,requestId);assert.equal(r.ok,true,r.error);assert.equal(r.result.settlements[0].status,'confirmed');assert.equal(r.result.settlements[0].toId,'sujay');assert.equal(r.result.settlements[0].amountMinor,100000);assert.equal(f.request(recipient,'recordReceivedSettlement',p,requestId).result.settlements.length,1);assert.equal(f.request(recipient,'recordReceivedSettlement',{...p,fromId:'sujay'}).ok,false);assert.equal(f.request(member,'recordReceivedSettlement',{...p,toId:'pujitha'}).ok,true);});
test('selecting a different account is not authentication; login throttles repeated failures',()=>{const f=fixture();for(let i=0;i<10;i++)assert.equal(f.request('', 'login',{userId:'sujay',code:f.codes.niyanth}).ok,false);assert.match(f.request('','login',{userId:'sujay',code:f.codes.sujay}).error,/Too many/);});
test('expired and logged out tokens cannot load trip data',()=>{const f=fixture(),token=f.login('sujay');const key=Object.keys(f.props).find(k=>k.startsWith('SESSION_'));f.props[key]=JSON.stringify({userId:'sujay',expires:0});assert.equal(f.request(token,'load').ok,false);const next=f.login('sujay');assert.equal(f.request(next,'logout').ok,true);assert.equal(f.request(next,'load').ok,false);});
test('snapshot never exposes code hashes, login identifiers, sessions, or Drive IDs',()=>{const f=fixture(),token=f.login('sujay'),r=f.request(token,'load');const json=JSON.stringify(r);for(const s of ['codeHash','AUTH_PEPPER','loginIdentifier','SESSION_','driveId'])assert.equal(json.includes(s),false);});
test('duplicate submissions return original result, reject different payload reuse, and keep one expense',()=>{const f=fixture(),token=f.login('sujay'),id=crypto.randomUUID(),p=f.expense();const a=f.request(token,'saveExpense',p,id),b=f.request(token,'saveExpense',p,id);assert.equal(a.ok,true,a.error);assert.equal(b.ok,true,b.error);assert.equal(b.result.expenses.length,1);assert.equal(a.result.savedId,b.result.savedId);assert.equal(f.tables.ExpenseSplits.length,6);assert.equal(f.request(token,'saveExpense',{...p,amount:'6000'},id).ok,false);});
test('outsiders cannot edit expenses; stale versions cannot overwrite newer edits',()=>{const f=fixture(),owner=f.login('niyanth'),other=f.login('pujitha');const added=f.request(owner,'saveExpense',f.expense());const id=added.result.savedId;assert.equal(f.request(other,'saveExpense',f.expense({id,version:1})).ok,false);const updated=f.request(owner,'saveExpense',f.expense({id,version:1,amount:'6000'}));assert.equal(updated.ok,true,updated.error);assert.equal(updated.result.splits.length,5);assert.equal(updated.result.splits.reduce((s,r)=>s+r.amountMinor,0),600000);assert.equal(f.request(owner,'saveExpense',f.expense({id,version:1})).ok,false);});
test('invalid splits fail before any expense, split, or audit writes',()=>{const f=fixture(),token=f.login('sujay'),before=f.commits;const r=f.request(token,'saveExpense',f.expense({splitType:'custom',allocations:{sujay:'1'}}));assert.equal(r.ok,false);assert.equal(f.tables.Expenses.length,1);assert.equal(f.tables.ExpenseSplits.length,1);assert.equal(f.commits,before);});
test('an atomic commit failure cannot leave partial expense or split rows',()=>{const f=fixture(),token=f.login('sujay');f.failCommit=true;assert.equal(f.request(token,'saveExpense',f.expense()).ok,false);assert.equal(f.tables.Expenses.length,1);assert.equal(f.tables.ExpenseSplits.length,1);});
test('private documents and their downloads remain inaccessible, including to trip admin',()=>{const f=fixture(),owner=f.login('pujitha'),admin=f.login('sujay');const p={title:'Private visa',kind:'file',category:'Visa & documents',notes:'Sensitive',sharedWith:[],file:{filename:'visa.pdf',mimeType:'application/pdf',base64:Buffer.from('%PDF-1.4\nSample').toString('base64')}};const r=f.request(owner,'saveDocument',p);assert.equal(r.ok,true,r.error);const id=r.result.savedId;assert.equal(f.request(admin,'load').result.documents.length,0);assert.equal(f.request(admin,'download',{id}).ok,false);assert.equal(f.request(admin,'deleteDocument',{id,version:1}).ok,false);assert.equal(f.request(owner,'download',{id}).ok,true);assert.equal(f.request(admin,'load').result.notifications.some(n=>n.entityId===id),false);});
test('revoking document access is enforced on the next read and download',()=>{const f=fixture(),owner=f.login('sujay'),guest=f.login('niyanth');const p={title:'Booking',kind:'file',category:'Travel',notes:'',sharedWith:['niyanth'],file:{filename:'booking.txt',mimeType:'text/plain',base64:Buffer.from('Hello').toString('base64')}};const r=f.request(owner,'saveDocument',p),id=r.result.savedId;assert.equal(f.request(guest,'download',{id}).ok,true);delete p.file;assert.equal(f.request(owner,'saveDocument',{...p,id,version:1,sharedWith:[]}).ok,true);assert.equal(f.request(guest,'download',{id}).ok,false);assert.equal(f.request(guest,'load').result.documents.length,0);assert.equal(f.request(guest,'load').result.notifications.some(n=>n.entityId===id),false);});
test('rejects executable uploads and mismatched image/PDF magic',()=>{const f=fixture(),token=f.login('sujay');for(const mimeType of ['image/svg+xml','text/html','application/pdf','image/png'])assert.equal(f.request(token,'saveDocument',{title:'Bad',kind:'file',category:'Travel',sharedWith:[],file:{filename:'bad',mimeType,base64:Buffer.from('<script>alert(1)</script>').toString('base64')}}).ok,false);assert.equal(Object.keys(f.files).length,0);});
test('repayment needs authenticated sender and recipient confirmation',()=>{const f=fixture(),sender=f.login('niyanth'),recipient=f.login('sujay'),third=f.login('pujitha');assert.equal(f.request(third,'recordSettlement',{fromId:'niyanth',toId:'sujay',amount:'1000',date:'2026-11-12'}).ok,false);const r=f.request(sender,'recordSettlement',{fromId:'niyanth',toId:'sujay',amount:'1000',date:'2026-11-12'});assert.equal(r.ok,true,r.error);const id=r.result.savedId;assert.equal(f.request(sender,'confirmSettlement',{id,version:1}).ok,false);assert.equal(f.request(third,'confirmSettlement',{id,version:1}).ok,false);const confirmed=f.request(recipient,'confirmSettlement',{id,version:1});assert.equal(confirmed.result.settlements[0].status,'confirmed');assert.equal(f.request(recipient,'confirmSettlement',{id,version:1}).ok,false);});
test('private flights are filtered and cannot be edited by other users',()=>{const f=fixture(),owner=f.login('pujitha'),other=f.login('sujay');const p={airline:'Test Airline',number:'TEST1',departure:'AAA',arrival:'BBB',departureAt:'2026-11-12T10:00',arrivalAt:'2026-11-12T15:00',departureZone:'+05:30',arrivalZone:'+07:00',pnr:'TESTONLY',passengers:['pujitha'],sharedWith:[]};const r=f.request(owner,'saveFlight',p);assert.equal(r.ok,true,r.error);assert.equal(f.request(other,'load').result.flights.length,0);assert.equal(f.request(other,'saveFlight',{...p,id:r.result.savedId,version:1}).ok,false);});
test('trip settings require admin; changing rates leaves historical expenses intact',()=>{const f=fixture(),admin=f.login('sujay'),other=f.login('niyanth');f.request(admin,'saveExpense',f.expense({amount:'100000',currency:'VND',rate:'0.0033'}));const s=f.request(admin,'load').result.settings,p={...s,budget:'100000',rates:{...s.rates,VND:'0.004'}};assert.equal(f.request(other,'saveSettings',p).ok,false);const r=f.request(admin,'saveSettings',p);assert.equal(r.ok,true,r.error);assert.equal(r.result.expenses[0].baseMinor,33000);assert.equal(r.result.expenses[0].rate,'0.0033');});
test('literal Sheet strings never become formulas',()=>{const f=fixture(),token=f.login('sujay');const r=f.request(token,'saveExpense',f.expense({title:'=IMPORTXML("https://example.com")'}));assert.equal(r.ok,true,r.error);assert.equal(r.result.expenses[0].title,'=IMPORTXML("https://example.com")');});
test('filenames must match the validated attachment content type',()=>{const f=fixture(),token=f.login('sujay');const r=f.request(token,'saveDocument',{title:'Spoofed',kind:'file',category:'Travel',sharedWith:[],file:{filename:'payload.html',mimeType:'application/pdf',base64:Buffer.from('%PDF-1.4\nFake').toString('base64')}});assert.equal(r.ok,false);assert.match(r.error,/extension/);});
test('flight validation rejects invalid times, dates, UTC offsets and reversed instants',()=>{const f=fixture(),token=f.login('sujay');const base={airline:'Test',number:'TEST',departure:'AAA',arrival:'BBB',departureAt:'2026-11-12T10:00',arrivalAt:'2026-11-12T17:00',departureZone:'+05:30',arrivalZone:'+07:00',passengers:['sujay'],sharedWith:[]};for(const patch of [{departureAt:'2026-02-30T10:00'},{departureAt:'2026-11-12T25:00'},{departureZone:'+14:59'},{arrivalZone:'Asia/Ho_Chi_Minh'},{arrivalAt:'2026-11-12T10:30'}])assert.equal(f.request(token,'saveFlight',{...base,...patch}).ok,false);});
test('manual doGet runs the guarded setup entry instead of reading an absent event',()=>{
 const f=fixture();let calls=0;f.context.initializeTrip=()=>{calls++;};f.context.HtmlService={createHtmlOutput:s=>s};assert.match(f.context.doGet(),/Trip initialized/);assert.equal(calls,1);
 f.context.initializeTrip=()=>{throw new Error('Owner check rejected');};assert.throws(()=>f.context.doGet(),/Owner check rejected/);
});
test('web requests to doGet do not enter the editor setup route',()=>{
 const f=fixture();let calls=0;f.context.initializeTrip=()=>{calls++;};f.context.HtmlService={createHtmlOutput:s=>s};assert.match(f.context.doGet({parameter:{}}),/Open the configured/);assert.equal(calls,0);
});
test('only an authenticated admin receives individual financial reports',()=>{
 const f=fixture(),admin=f.login('sujay'),member=f.login('niyanth');f.request(admin,'saveExpense',f.expense());
 const r=f.request(admin,'adminReport');assert.equal(r.ok,true,r.error);assert.equal(r.result.adminMembers.length,5);assert.equal(r.result.expenses.length,1);assert.equal(r.result.splits.length,5);
 assert.equal(f.request(member,'adminReport',{role:'admin',userId:'sujay',me:{id:'sujay',role:'admin'}}).ok,false);
 assert.equal(f.request('0'.repeat(64),'adminReport').ok,false);assert.equal(f.request(member,'load').result.adminMembers,undefined);
 for(const secret of ['codeHash','loginIdentifier','driveId','AUTH_PEPPER'])assert.equal(JSON.stringify(r).includes(secret),false);
});
test('admin report respects private document access and rechecks admin role on every request',()=>{
 const f=fixture(),admin=f.login('sujay'),owner=f.login('pujitha');f.request(owner,'saveDocument',{title:'Private visa',kind:'note',category:'Visa & documents',notes:'Private details',sharedWith:[]});
 const r=f.request(admin,'adminReport');assert.equal(r.ok,true,r.error);assert.equal(r.result.documents.length,0);
 const role=f.context.SCHEMA_.Users.indexOf('role'),id=f.context.SCHEMA_.Users.indexOf('id');f.tables.Users.find(row=>row[id]==='sujay')[role]='member';assert.equal(f.request(admin,'adminReport').ok,false);
});
test('password changes require current credential, affect only the signed-in user and revoke all their sessions',()=>{
 const f=fixture(),owner=f.login('niyanth'),otherSession=f.login('niyanth'),admin=f.login('sujay'),salt='c'.repeat(64),next='d'.repeat(64);
 assert.equal(f.request(owner,'changePassword',{currentCode:f.codes.sujay,newCode:next,salt}).ok,false);
 assert.equal(f.request(owner,'changePassword',{currentCode:f.codes.niyanth,newCode:'weak',salt}).ok,false);
 const r=f.request(owner,'changePassword',{currentCode:f.codes.niyanth,newCode:next,salt,userId:'sujay'});assert.equal(r.ok,true,r.error);
 assert.equal(f.request(owner,'load').ok,false);assert.equal(f.request(otherSession,'load').ok,false);assert.equal(f.request(admin,'load').ok,true);
 assert.equal(f.request('','login',{userId:'niyanth',code:f.codes.niyanth}).ok,false);assert.equal(f.request('','login',{userId:'niyanth',code:next}).ok,true);
 assert.equal(f.request('','authInfo',{userId:'niyanth'}).result.salt,salt);
 const audit=JSON.stringify(f.tables.AuditLog);assert.equal(audit.includes(next),false);assert.equal(audit.includes(f.codes.niyanth),false);
});
test('password change failure keeps old credentials and sessions; repeated wrong current credentials are throttled',()=>{
 const f=fixture(),owner=f.login('pujitha'),payload={currentCode:f.codes.pujitha,newCode:'e'.repeat(64),salt:'f'.repeat(64)};f.failCommit=true;assert.equal(f.request(owner,'changePassword',payload).ok,false);f.failCommit=false;assert.equal(f.request(owner,'load').ok,true);assert.equal(f.request('','login',{userId:'pujitha',code:f.codes.pujitha}).ok,true);
 for(let i=0;i<10;i++)assert.equal(f.request(owner,'changePassword',{...payload,currentCode:'0'.repeat(64)}).ok,false);
 assert.match(f.request(owner,'changePassword',payload).error,/Too many/);
 assert.equal(f.request('0'.repeat(64),'changePassword',payload).ok,false);
});
test('only the admin can add an access code for another traveler; their own password and sessions keep working and the code is never logged',()=>{
 const f=fixture(),admin=f.login('sujay'),member=f.login('niyanth'),other=f.login('pujitha');
 assert.match(f.request(other,'adminResetCode',{userId:'niyanth'}).error,/Only the trip admin/);
 assert.match(f.request(admin,'adminResetCode',{userId:'sujay'}).error,/Change password/);
 assert.match(f.request(admin,'adminResetCode',{userId:'nobody'}).error,/active traveler/);
 const r=f.request(admin,'adminResetCode',{userId:'niyanth'});assert.equal(r.ok,true,r.error);
 assert.equal(r.result.userId,'niyanth');assert.match(r.result.code,/^[a-f0-9]{64}$/);
 assert.equal(f.request(member,'load').ok,true,'existing sessions stay signed in');
 assert.equal(f.request('','login',{userId:'niyanth',code:f.codes.niyanth}).ok,true,'their own credential still works');
 assert.equal(f.request('','login',{userId:'niyanth',code:r.result.code}).ok,true,'new code signs in');
 assert.equal(f.request('','authInfo',{userId:'niyanth'}).result.salt,'','authInfo still describes their own credential');
 const again=f.request(admin,'adminResetCode',{userId:'niyanth'});assert.equal(again.ok,true,again.error);
 assert.equal(f.request('','login',{userId:'niyanth',code:r.result.code}).ok,false,'a newer code replaces the earlier one');
 assert.equal(f.request('','login',{userId:'niyanth',code:again.result.code}).ok,true);assert.equal(f.request('','login',{userId:'niyanth',code:f.codes.niyanth}).ok,true);
 assert.equal(f.request(other,'load').ok,true,'other travelers stay signed in');
 const stored=JSON.stringify(f.tables)+JSON.stringify(f.props);assert.equal(stored.includes(again.result.code),false,'the code is not stored or logged in readable form');
 const audit=f.tables.AuditLog.slice(1).map(row=>row.join('|')).find(row=>row.includes('Reset an access code'));assert.ok(audit,'reset is audited');
});
test('a traveler with a password keeps it after an admin code is added, and a later password change retires the admin code',()=>{
 const f=fixture(),admin=f.login('sujay'),owner=f.login('vedavathi'),salt='e'.repeat(64),password='f'.repeat(64),later='a'.repeat(64);
 assert.equal(f.request(owner,'changePassword',{currentCode:f.codes.vedavathi,newCode:password,salt}).ok,true);
 const r=f.request(admin,'adminResetCode',{userId:'vedavathi'});assert.equal(r.ok,true,r.error);
 assert.equal(f.request('','authInfo',{userId:'vedavathi'}).result.salt,salt,'password salt is still offered');
 assert.equal(f.request('','login',{userId:'vedavathi',code:password}).ok,true,'password proof still signs in');
 const viaCode=f.request('','login',{userId:'vedavathi',code:r.result.code});assert.equal(viaCode.ok,true,'admin code signs in');
 assert.equal(f.request(viaCode.result.token,'changePassword',{currentCode:r.result.code,newCode:later,salt:'b'.repeat(64)}).ok,true,'the admin code can authorize a password change');
 assert.equal(f.request('','login',{userId:'vedavathi',code:r.result.code}).ok,false,'a new password retires the admin code');
 assert.equal(f.request('','login',{userId:'vedavathi',code:later}).ok,true);
});
test('a separate PIN and password both sign in; changing either preserves the other',()=>{
 const f=fixture(),owner=f.login('niyanth'),pin='1'.repeat(64),pinSalt='2'.repeat(64),password='3'.repeat(64),passwordSalt='4'.repeat(64);
 const added=f.request(owner,'changePin',{currentCode:f.codes.niyanth,newCode:pin,salt:pinSalt,userId:'sujay'});assert.equal(added.ok,true,added.error);
 assert.equal(f.request(owner,'load').ok,false,'PIN setup revokes old sessions');
 assert.equal(f.request('','authInfo',{userId:'niyanth',method:'pin'}).result.salt,pinSalt);assert.equal(f.request('','authInfo',{userId:'niyanth'}).result.salt,'');
 assert.equal(f.request('','login',{userId:'niyanth',code:f.codes.niyanth}).ok,true,'original password/access code still works');
 const pinLogin=f.request('','login',{userId:'niyanth',code:pin,method:'pin'});assert.equal(pinLogin.ok,true,pinLogin.error);
 assert.equal(f.request('','login',{userId:'niyanth',code:pin,method:'password'}).ok,false,'PIN cannot masquerade as password');
 assert.equal(f.request('','login',{userId:'sujay',code:pin,method:'pin'}).ok,false,'PIN belongs only to owner');
 assert.equal(f.request(pinLogin.result.token,'changePassword',{currentCode:f.codes.niyanth,newCode:password,salt:passwordSalt}).ok,true);
 assert.equal(f.request('','login',{userId:'niyanth',code:password,method:'password'}).ok,true);
 const stillPin=f.request('','login',{userId:'niyanth',code:pin,method:'pin'});assert.equal(stillPin.ok,true,'changing password preserves PIN');
 const replacement='5'.repeat(64);assert.equal(f.request(stillPin.result.token,'changePin',{currentCode:password,newCode:replacement,salt:'6'.repeat(64)}).ok,true);
 assert.equal(f.request('','login',{userId:'niyanth',code:pin,method:'pin'}).ok,false,'old PIN revoked');assert.equal(f.request('','login',{userId:'niyanth',code:replacement,method:'pin'}).ok,true);
 assert.equal(f.request('','login',{userId:'niyanth',code:password}).ok,true,'password still works after replacing PIN');
 const audit=JSON.stringify(f.tables.AuditLog);assert.equal(audit.includes(pin),false);assert.equal(audit.includes(password),false);
});
test('PIN updates need a session and the current password, fail atomically, and share login throttling',()=>{
 const f=fixture(),token=f.login('sujay'),p={currentCode:f.codes.sujay,newCode:'7'.repeat(64),salt:'8'.repeat(64)};
 assert.equal(f.request('','changePin',p).ok,false);assert.equal(f.request(token,'changePin',{...p,currentCode:f.codes.niyanth}).ok,false);
 f.failCommit=true;assert.equal(f.request(token,'changePin',p).ok,false);f.failCommit=false;assert.equal(f.request('','authInfo',{userId:'sujay',method:'pin'}).result.salt,'');assert.equal(f.request(token,'load').ok,true);
 for(let i=0;i<10;i++)assert.equal(f.request('','login',{userId:'sujay',code:'0'.repeat(64),method:i%2?'password':'pin'}).ok,false);
 assert.match(f.request('','login',{userId:'sujay',code:f.codes.sujay}).error,/Too many/);
});
// ---- Passkeys (Face ID). Every assertion below is a real P-256 signature from node:crypto.
const register=(f,token,key,o)=>f.request(token,'passkeyRegister',key.create(o));
const passkey=(f,payload)=>f.request('','passkeyLogin',payload);
test('the pure P-256 verifier agrees with node:crypto and rejects tampering',()=>{
 const f=fixture(),key=authenticator(),spki=key.publicKey.export({type:'spki',format:'der'}),x=spki.subarray(27,59).toString('hex'),y=spki.subarray(59).toString('hex');
 for(let i=0;i<12;i++){const message=crypto.randomBytes(1+i*13),signature=key.sign(message);assert.equal(f.context.verifyP256_(x,y,[...message],[...signature]),true);
  const changed=Buffer.from(message);changed[0]^=1;assert.equal(f.context.verifyP256_(x,y,[...changed],[...signature]),false);
  const other=authenticator().publicKey.export({type:'spki',format:'der'});assert.equal(f.context.verifyP256_(other.subarray(27,59).toString('hex'),other.subarray(59).toString('hex'),[...message],[...signature]),false);}
});
test('a traveler sets up Face ID, signs in with it, and the snapshot exposes only id, label and date',()=>{
 const f=fixture(),token=f.login('niyanth'),key=authenticator();
 assert.equal(f.request('0'.repeat(64),'passkeyRegister',key.create()).ok,false);
 const r=register(f,token,key);assert.equal(r.ok,true,r.error);assert.deepEqual(Object.keys(r.result.me.passkeys[0]).sort(),['createdAt','id','label']);assert.equal(r.result.me.passkeys[0].id,key.id);assert.equal(r.result.me.passkeys[0].label,'Test phone');
 const spki=key.publicKey.export({type:'spki',format:'der'}).subarray(27).toString('hex');
 for(const s of [spki.slice(0,64),spki.slice(64),'k1$','codeHash'])assert.equal(JSON.stringify(f.request(token,'load')).includes(s),false);
 for(let i=0;i<3;i++){const signed=passkey(f,key.get());assert.equal(signed.ok,true,signed.error);assert.equal(signed.result.data.me.id,'niyanth');assert.equal(f.request(signed.result.token,'load').ok,true);}
 assert.equal(f.tables.AuditLog.filter(row=>row.includes('Signed in with Face ID')).length,3);
 assert.equal(passkey(f,key.get({userHandle:Buffer.from('niyanth').toString('hex')})).ok,true);
 assert.match(passkey(f,key.get({userHandle:Buffer.from('sujay').toString('hex')})).error,/different traveler/);
});
test('Face ID sign-in rejects other websites, missing verification, stale, future and replayed approvals, and tampering',()=>{
 const f=fixture(),token=f.login('vedavathi'),key=authenticator();assert.equal(register(f,token,key).ok,true);
 assert.match(passkey(f,key.get({origin:'https://evil.example'})).error,/different website/);
 assert.match(passkey(f,key.get({rpId:'evil.example'})).error,/different website/);
 assert.match(passkey(f,key.get({flags:1})).error,/confirm it is you/);
 assert.match(passkey(f,key.get({t:Date.now()-6*60000})).error,/expired/);
 assert.match(passkey(f,key.get({t:Date.now()+6*60000})).error,/expired/);
 const once=key.get();assert.equal(passkey(f,once).ok,true);assert.match(passkey(f,once).error,/already used/);
 const tampered=key.get(),sig=Buffer.from(tampered.signature,'hex');sig[sig.length-1]^=1;assert.equal(passkey(f,{...tampered,signature:sig.toString('hex')}).ok,false);
 const other=authenticator();assert.match(passkey(f,other.get()).error,/no longer set up/);
 const create=key.create();assert.equal(passkey(f,{...create,signature:key.get().signature}).ok,false);
 assert.equal(passkey(f,{credentialId:'XYZ'}).ok,false);
 assert.equal(passkey(f,key.get()).ok,true,'a valid approval still works after rejected ones');
});
test('repeated failed Face ID attempts share the sign-in lockout',()=>{
 const f=fixture(),token=f.login('pujitha'),key=authenticator();assert.equal(register(f,token,key).ok,true);
 for(let i=0;i<10;i++)assert.equal(passkey(f,key.get({flags:1})).ok,false);
 assert.match(passkey(f,key.get()).error,/Too many/);assert.match(f.request('','login',{userId:'pujitha',code:f.codes.pujitha}).error,/Too many/);
});
test('Face ID setup validates the response, limits devices, refuses another traveler’s passkey and is safe to retry',()=>{
 const f=fixture(),token=f.login('sujay'),key=authenticator();
 assert.match(register(f,token,key,{origin:'https://evil.example'}).error,/different website/);
 const wrongType=key.get();assert.equal(f.request(token,'passkeyRegister',{...key.create(),clientDataJSON:wrongType.clientDataJSON}).ok,false);
 assert.match(f.request(token,'passkeyRegister',{...key.create(),algorithm:-257}).error,/does not support/);
 const rsa=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('hex');assert.equal(f.request(token,'passkeyRegister',{...key.create(),publicKey:rsa}).ok,false);
 assert.match(f.request(token,'passkeyRegister',{...key.create(),credentialId:'ab'.repeat(20)}).error,/Invalid passkey data/);
 const first=key.create();assert.equal(f.request(token,'passkeyRegister',first).ok,true);const retry=f.request(token,'passkeyRegister',first);assert.equal(retry.ok,true,retry.error);assert.equal(retry.result.me.passkeys.length,1);
 assert.match(register(f,f.login('niyanth'),key).error,/already in use/);
 for(let i=0;i<4;i++)assert.equal(register(f,token,authenticator()).ok,true);
 assert.match(register(f,token,authenticator()).error,/up to 5 devices/);
});
test('passwords, PINs and admin access codes keep working beside Face ID, and changing them keeps the passkey',()=>{
 const f=fixture(),key=authenticator();let token=f.login('niyanth');assert.equal(register(f,token,key).ok,true);
 assert.equal(f.request('','authInfo',{userId:'niyanth'}).result.salt,'','the original access code has no salt; a passkey part is never mistaken for one');
 assert.equal(f.request('','login',{userId:'niyanth',code:f.codes.niyanth}).ok,true);
 const pin='1'.repeat(64),password='3'.repeat(64);
 assert.equal(f.request(token,'changePin',{currentCode:f.codes.niyanth,newCode:pin,salt:'2'.repeat(64)}).ok,true);assert.equal(passkey(f,key.get()).ok,true);
 token=f.login('niyanth');assert.equal(f.request(token,'changePassword',{currentCode:f.codes.niyanth,newCode:password,salt:'4'.repeat(64)}).ok,true);
 assert.equal(f.request('','authInfo',{userId:'niyanth'}).result.salt,'4'.repeat(64));assert.equal(f.request('','login',{userId:'niyanth',code:password}).ok,true);assert.equal(f.request('','login',{userId:'niyanth',method:'pin',code:pin}).ok,true);
 const signed=passkey(f,key.get());assert.equal(signed.ok,true,signed.error);
 assert.equal(f.request(f.login('sujay'),'adminResetCode',{userId:'niyanth'}).ok,true);assert.equal(passkey(f,key.get()).ok,true);
});
test('travelers remove their own Face ID; only the admin clears another traveler’s',()=>{
 const f=fixture(),owner=f.login('vishanu'),admin=f.login('sujay'),member=f.login('pujitha'),a=authenticator(),b=authenticator();
 assert.equal(register(f,owner,a).ok,true);assert.equal(register(f,owner,b).ok,true);
 assert.equal(f.request(admin,'adminReport').result.adminMembers.find(m=>m.id==='vishanu').passkeys,2);
 const removed=f.request(owner,'passkeyRemove',{credentialId:a.id});assert.equal(removed.ok,true,removed.error);assert.deepEqual(removed.result.me.passkeys.map(k=>k.id),[b.id]);
 assert.match(passkey(f,a.get()).error,/no longer set up/);assert.equal(passkey(f,b.get()).ok,true);assert.match(f.request(owner,'passkeyRemove',{credentialId:a.id}).error,/already removed/);
 assert.match(f.request(member,'adminClearPasskeys',{userId:'vishanu'}).error,/Only the trip admin/);
 assert.equal(f.request(admin,'adminClearPasskeys',{userId:'sujay'}).ok,false);
 const cleared=f.request(admin,'adminClearPasskeys',{userId:'vishanu'});assert.equal(cleared.ok,true,cleared.error);assert.deepEqual(cleared.result,{userId:'vishanu',removed:1});
 assert.equal(passkey(f,b.get()).ok,false);assert.equal(f.request(admin,'adminClearPasskeys',{userId:'vishanu'}).ok,false);
 assert.equal(f.request('','login',{userId:'vishanu',code:f.codes.vishanu}).ok,true);assert.equal(f.request(owner,'load').ok,true,'existing sessions stay signed in');
});
