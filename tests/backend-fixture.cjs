const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');

function fixture({origin='https://sujaykatta.github.io'}={}){
 const props={SHEET_ID:'test-sheet',AUTH_PEPPER:'server-only-pepper',DRIVE_FOLDER_ID:'vault',FRONTEND_ORIGIN:origin},tables={},files={};let locked=false,commits=0,failCommit=false;
 const context={console:{error(){}},Date,JSON,Object,Set,BigInt,Array,Number,String,Math,RegExp,Error,
  PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]??null,setProperty:(k,v)=>props[k]=v,deleteProperty:k=>delete props[k],getProperties:()=>({...props}),setProperties:o=>Object.assign(props,o)})},
  LockService:{getScriptLock:()=>({tryLock:()=>{locked=true;return true;},hasLock:()=>locked,releaseLock:()=>locked=false})},
  Utilities:{getUuid:()=>crypto.randomUUID(),DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'},computeDigest:(_,s)=>[...crypto.createHash('sha256').update(Array.isArray(s)?Buffer.from(s.map(b=>{assert.ok(Number.isInteger(b)&&b>=-128&&b<=127,'Apps Script bytes are signed');return b&255;})):s).digest()].map(b=>b>127?b-256:b),base64Decode:s=>[...Buffer.from(s,'base64')],base64Encode:b=>Buffer.from(b).toString('base64'),newBlob:(bytes,mimeType,filename)=>({bytes,mimeType,filename})},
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

// A software passkey: a real P-256 key that signs WebAuthn data exactly as a phone would.
function authenticator({origin='https://sujaykatta.github.io',rpId='sujaykatta.github.io'}={}){
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ec',{namedCurve:'P-256'}),id=crypto.randomBytes(20),sha=b=>crypto.createHash('sha256').update(b).digest();
 const challenge=(t=Date.now())=>{const b=Buffer.alloc(24);b.writeBigUInt64BE(BigInt(t));crypto.randomBytes(16).copy(b,8);return b.toString('base64url');};
 const clientData=(type,o)=>Buffer.from(JSON.stringify({type,challenge:o.challengeValue||challenge(o.t),origin:o.origin||origin,crossOrigin:false}));
 function create(o={}){const cd=clientData('webauthn.create',o),auth=Buffer.concat([sha(o.rpId||rpId),Buffer.from([0x45]),Buffer.alloc(4),Buffer.alloc(16),Buffer.from([0,id.length]),id,Buffer.from('a5','hex')]);return {credentialId:id.toString('hex'),clientDataJSON:cd.toString('hex'),authenticatorData:auth.toString('hex'),publicKey:publicKey.export({type:'spki',format:'der'}).toString('hex'),algorithm:-7,label:'Test phone'};}
 function get(o={}){const cd=clientData('webauthn.get',o),auth=Buffer.concat([sha(o.rpId||rpId),Buffer.from([o.flags??5]),Buffer.from([0,0,0,0])]);return {credentialId:id.toString('hex'),clientDataJSON:cd.toString('hex'),authenticatorData:auth.toString('hex'),signature:crypto.sign('sha256',Buffer.concat([auth,sha(cd)]),privateKey).toString('hex'),...(o.userHandle?{userHandle:o.userHandle}:{})};}
 return {id:id.toString('hex'),create,get,sign:m=>crypto.sign('sha256',m,privateKey),publicKey};
}
module.exports={fixture,authenticator};
