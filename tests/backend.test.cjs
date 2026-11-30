const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
function fixture(){
 const props={SHEET_ID:'test-sheet',AUTH_PEPPER:'server-only-pepper',DRIVE_FOLDER_ID:'vault'},tables={},files={};let locked=false,commits=0,failCommit=false;
 const context={console:{error(){}},Date,JSON,Object,Set,BigInt,Array,Number,String,Math,RegExp,Error,
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]??null,setProperty:(k,v)=>props[k]=v,deleteProperty:k=>delete props[k],getProperties:()=>({...props}),setProperties:o=>Object.assign(props,o)})},
  LockService:{getScriptLock:()=>({tryLock:()=>{locked=true;return true;},hasLock:()=>locked,releaseLock:()=>locked=false})},
  Utilities:{getUuid:()=>crypto.randomUUID(),DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_,s)=>[...crypto.createHash('sha256').update(s).digest()],base64Decode:s=>[...Buffer.from(s,'base64')],base64Encode:b=>Buffer.from(b).toString('base64'),newBlob:(bytes,mimeType,filename)=>({bytes,mimeType,filename})},
  DriveApp:{getFolderById:()=>({createFile:blob=>{const id=crypto.randomUUID();files[id]={...blob,trashed:false};return{getId:()=>id};}}),getFileById:id=>({getBlob:()=>({getBytes:()=>files[id].bytes}),setTrashed:v=>files[id].trashed=v})},
  Sheets:{Spreadsheets:{Values:{batchGet:(_,opt)=>({valueRanges:opt.ranges.map(range=>({values:structuredClone(tables[range.match(/'([^']+)'/)[1]])}))})},batchUpdate:({requests})=>{commits++;if(failCommit)throw new Error('Simulated atomic commit failure');const next=structuredClone(tables);for(const req of requests){const op=req.appendCells||req.updateCells;const name=Object.keys(context.SCHEMA_)[op.sheetId ?? op.start.sheetId];const rows=op.rows.map(r=>r.values.map(c=>Object.values(c.userEnteredValue)[0]));if(req.appendCells)next[name].push(...rows);else rows.forEach((r,i)=>next[name][op.start.rowIndex+i]=r);}Object.assign(tables,next);}}}
 };
 vm.createContext(context);for(const file of ['Core.gs','Code.gs'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../backend',file),'utf8'),context,{filename:file});
 const schema=context.SCHEMA_;const ids=Object.fromEntries(Object.keys(schema).map((name,i)=>[name,i]));props.SHEET_TAB_IDS=JSON.stringify(ids);Object.keys(schema).forEach(name=>tables[name]=[Array.from(schema[name])]);
 const encode=(table,record)=>tables[table].push(schema[table].map(k=>typeof record[k]==='object'?JSON.stringify(record[k]):record[k]??''));
 const codes={};for(const u of context.TripCore.MEMBERS){const code=crypto.randomBytes(32).toString('hex');codes[u.id]=code;encode('Users',{...u,loginIdentifier:u.id,status:'active',codeHash:context.hashCode_(code),createdAt:'2026-10-15',updatedAt:'2026-10-15'});}
 encode('TripSettings',{id:'trip',name:'Test trip',startDate:'',endDate:'',budgetMinor:10000000,rates:{INR:'1',VND:'0.0033',USD:'84',EUR:'92',GBP:'110',SGD:'64',THB:'2.5',JPY:'0.56'},version:1});
 const rpc=r=>JSON.parse(JSON.stringify(context.rpc(JSON.parse(JSON.stringify(r)))));
 const login=id=>{const r=rpc({action:'login',payload:{userId:id,code:codes[id]}});assert.equal(r.ok,true,r.error);return r.result.token;};
 const request=(token,action,payload={},requestId=crypto.randomUUID())=>rpc({token,action,payload,requestId});
 const expense=(overrides={})=>({title:'Activity',amount:'5000',currency:'INR',rate:'1',category:'Experiences',date:'2026-11-12',payerId:'sujay',participants:context.TripCore.MEMBERS.map(u=>u.id),splitType:'equal',notes:'',...overrides});
 return {context,props,tables,files,login,request,expense,codes,get commits(){return commits;},set failCommit(v){failCommit=v;}};
}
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
