/* Server entry points: doGet and rpc. All helpers end in _ and cannot be called by google.script.run. */
var SCHEMA_ = {
  Users: ['id','name','loginIdentifier','role','status','codeHash','createdAt','updatedAt'],
  Expenses: ['id','title','originalMinor','currency','rate','baseMinor','category','date','payerId','notes','splitType','allocations','ownerId','version','deleted','createdAt','updatedAt'],
  ExpenseSplits: ['id','expenseId','version','userId','amountMinor','createdAt','updatedAt'],
  Settlements: ['id','fromId','toId','amountMinor','date','notes','status','ownerId','version','createdAt','updatedAt'],
  Flights: ['id','airline','number','departure','arrival','departureAt','arrivalAt','departureZone','arrivalZone','pnr','passengers','baggage','terminal','bookingUrl','checkinUrl','notes','reminder','sharedWith','ownerId','version','deleted','createdAt','updatedAt'],
  Documents: ['id','title','kind','category','notes','url','date','checked','sharedWith','ownerId','driveId','mimeType','filename','size','expenseId','flightId','version','deleted','createdAt','updatedAt'],
  TripSettings: ['id','name','startDate','endDate','budgetMinor','rates','version','createdAt','updatedAt'],
  AuditLog: ['id','actorId','action','entityId','requestId','requestHash','audience','before','after','createdAt','updatedAt']
};
var JSON_FIELDS_ = ['allocations','passengers','sharedWith','rates','audience','before','after'];
function props_() { return PropertiesService.getScriptProperties(); }
function uuid_() { return Utilities.getUuid(); }
function now_() { return new Date().toISOString(); }
function secret_() { return uuid_().replace(/-/g, '') + uuid_().replace(/-/g, ''); }
function digest_(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8).map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join(''); }
function hashCode_(code) { return digest_(props_().getProperty('AUTH_PEPPER') + ':' + code); }
function equal_(a,b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; var x = 0; for(var i=0;i<a.length;i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
function clean_(r) { return Object.fromEntries(Object.entries(r).filter(([k]) => k !== '_row' && k !== 'codeHash' && k !== 'driveId')); }
function doGet(e) {
  if (!e || !e.parameter) {
    initializeTrip();
    return HtmlService.createHtmlOutput('Trip initialized. See the execution log for your Sheet link and access codes.');
  }
  var origin = props_().getProperty('FRONTEND_ORIGIN');
  var channel = String(e.parameter.channel || '');
  if (!origin || !/^[a-f0-9]{64}$/.test(channel)) return HtmlService.createHtmlOutput('Open the configured Vietnam Together website to sign in.');
  var template = HtmlService.createTemplateFromFile('Bridge');
  template.origin = JSON.stringify(origin); template.channel = JSON.stringify(channel);
  return template.evaluate().setTitle('Vietnam Together connection').setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function column_(number) { var result='';while(number>0){number--;result=String.fromCharCode(65+number%26)+result;number=Math.floor(number/26);}return result; }
function db_() {
  var id = props_().getProperty('SHEET_ID');
  if (!id) throw new Error('The trip backend has not been set up.');
  var names = Object.keys(SCHEMA_);
  var values = Sheets.Spreadsheets.Values.batchGet(id, { ranges: names.map(n => "'" + n + "'!A:" + column_(SCHEMA_[n].length)), valueRenderOption: 'UNFORMATTED_VALUE' }).valueRanges;
  var db = { _id: id, _requests: [] };
  names.forEach((name, i) => { var rows = values[i].values || []; if (JSON.stringify(rows[0]) !== JSON.stringify(SCHEMA_[name])) throw new Error('Sheet schema mismatch: ' + name); db[name] = rows.slice(1).map((row, ix) => { var record = { _row: ix + 1 }; SCHEMA_[name].forEach((key, col) => { var value = row[col] == null ? '' : row[col]; record[key] = JSON_FIELDS_.includes(key) && value !== '' ? JSON.parse(value) : value; }); return record; }).filter(r => r.id); });
  db._sheetIds = JSON.parse(props_().getProperty('SHEET_TAB_IDS'));
  return db;
}
function write_(db, table, record) {
  var cellValues = SCHEMA_[table].map(key => { var v = record[key] == null ? '' : record[key]; if (typeof v === 'object') v = JSON.stringify(v); return { userEnteredValue: typeof v === 'number' ? { numberValue: v } : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) } }; });
  var old = db[table].find(x => x.id === record.id);
  if (old) {
    record._row = old._row;
    db._requests.push({ updateCells: { start: { sheetId: db._sheetIds[table], rowIndex: old._row, columnIndex: 0 }, rows: [{ values: cellValues }], fields: 'userEnteredValue' } });
    db[table][db[table].indexOf(old)] = record;
  } else {
    record._row = db[table].length + 1;
    db._requests.push({ appendCells: { sheetId: db._sheetIds[table], rows: [{ values: cellValues }], fields: 'userEnteredValue' } }); db[table].push(record);
  }
}
function commit_(db) { if (db._requests.length) Sheets.Spreadsheets.batchUpdate({ requests: db._requests }, db._id); }
function audit_(db, user, action, entityId, request, before, after, audience) {
  var time = now_();
  write_(db, 'AuditLog', { id: uuid_(), actorId: user.id, action, entityId, requestId: request.requestId || '', requestHash: request.requestId ? digest_(JSON.stringify({ action: request.action, payload: request.payload })) : '', audience: audience || TripCore.MEMBERS.map(u=>u.id), before: before ? clean_(before) : null, after: after ? clean_(after) : null, createdAt: time, updatedAt: time });
}
function session_(token, db) {
  TripCore.assert(typeof token === 'string' && /^[a-f0-9]{64}$/.test(token), 'Session expired. Please sign in again.');
  var key = 'SESSION_' + digest_(token); var value = props_().getProperty(key);
  TripCore.assert(value, 'Session expired. Please sign in again.'); var s = JSON.parse(value);
  if (s.expires < Date.now()) { props_().deleteProperty(key); throw new Error('Session expired. Please sign in again.'); }
  var user = db.Users.find(u=>u.id === s.userId && u.status === 'active');
  TripCore.assert(user, 'Account is unavailable.'); return user;
}
// codeHash holds the traveler's own credential (original access code hash, or p1$salt$hash for a password),
// optionally followed by |c$hash for one admin-issued access code. Any of them signs in.
function credentials_(user) { return String(user.codeHash || '').split('|').filter(Boolean); }
function matchesCode_(user, code) {
  var hashed=hashCode_(code);
  return credentials_(user).filter(function(part){return part.indexOf('n1$')!==0&&part.indexOf('k1$')!==0;}).some(function(part){var parts=part.split('$');return equal_(hashed,parts[0]==='p1'?parts[2]:parts[0]==='c'?parts[1]:part);});
}
function matchesPin_(user,code){var part=credentials_(user).find(function(value){return value.indexOf('n1$')===0;});return !!part && equal_(hashCode_(code),part.split('$')[2]);}
// ---- Passkeys (Face ID, Touch ID, fingerprint). Only public keys are stored, as extra codeHash parts:
// k1$<credentialIdHex>$<xHex>$<yHex>$<createdMs>$<label>. Assertions are verified as ES256 (P-256 ECDSA).
// The browser makes the challenge (8-byte time + 16 random bytes) so Face ID starts on the tap itself;
// the server accepts it only within 5 minutes and only once (PKUSED_ keys), and checks origin and RP ID.
var PASSKEY_LIMIT_ = 5, PASSKEY_WINDOW_ = 5 * 60000;
function big_(hex) { return BigInt('0x' + (hex || '0')); }
var P256_ = { p: big_('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff'), n: big_('ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'), b: big_('5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b'), gx: big_('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'), gy: big_('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5') };
function bytes_(hex, max) { TripCore.assert(typeof hex === 'string' && hex.length > 0 && hex.length % 2 === 0 && hex.length <= max * 2 && /^[a-f0-9]+$/.test(hex), 'Invalid passkey data.'); var out = []; for (var i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16)); return out; }
function hexOf_(bytes) { return bytes.map(function(b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join(''); }
function sha256Bytes_(bytes) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes.map(function(b) { return b > 127 ? b - 256 : b; })).map(function(b) { return (b + 256) % 256; }); }
function b64urlBytes_(s) {
  TripCore.assert(typeof s === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(s), 'Invalid passkey challenge.');
  var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', out = [], buf = 0, bits = 0;
  for (var i = 0; i < s.length; i++) { buf = (buf << 6) | abc.indexOf(s.charAt(i)); bits += 6; if (bits >= 8) { bits -= 8; out.push((buf >> bits) & 255); buf &= (1 << bits) - 1; } }
  return out;
}
function mod_(a, m) { var r = a % m; return r < BigInt(0) ? r + m : r; }
function inv_(a, m) { var zero = BigInt(0), t = zero, nt = BigInt(1), r = m, nr = mod_(a, m); while (nr !== zero) { var q = r / nr, x = t - q * nt; t = nt; nt = x; x = r - q * nr; r = nr; nr = x; } return mod_(t, m); }
// Jacobian coordinates [X, Y, Z]; Z = 0 is the point at infinity. P-256 has a = -3.
function pDouble_(P) {
  var p = P256_.p, zero = BigInt(0); if (P[2] === zero || P[1] === zero) return [zero, BigInt(1), zero];
  var delta = P[2] * P[2] % p, gamma = P[1] * P[1] % p, beta = P[0] * gamma % p, alpha = BigInt(3) * mod_(P[0] - delta, p) % p * ((P[0] + delta) % p) % p;
  var x = mod_(alpha * alpha - BigInt(8) * beta, p), z = mod_((P[1] + P[2]) * (P[1] + P[2]) - gamma - delta, p);
  return [x, mod_(alpha * mod_(BigInt(4) * beta - x, p) - BigInt(8) * (gamma * gamma % p), p), z];
}
function pAdd_(P, Q) {
  var p = P256_.p, zero = BigInt(0); if (P[2] === zero) return Q; if (Q[2] === zero) return P;
  var z1 = P[2] * P[2] % p, z2 = Q[2] * Q[2] % p, u1 = P[0] * z2 % p, u2 = Q[0] * z1 % p, s1 = P[1] * Q[2] % p * z2 % p, s2 = Q[1] * P[2] % p * z1 % p, h = mod_(u2 - u1, p), r = mod_(s2 - s1, p);
  if (h === zero) return r === zero ? pDouble_(P) : [zero, BigInt(1), zero];
  var hh = h * h % p, hhh = hh * h % p, v = u1 * hh % p, x = mod_(r * r - hhh - BigInt(2) * v, p);
  return [x, mod_(r * mod_(v - x, p) - s1 * hhh, p), P[2] * Q[2] % p * h % p];
}
function onCurve_(x, y) { var p = P256_.p; return x >= BigInt(0) && y >= BigInt(0) && x < p && y < p && mod_(y * y - (x * x % p * x - BigInt(3) * x + P256_.b), p) === BigInt(0); }
function derSignature_(b) {
  function int(at) { TripCore.assert(b[at] === 2 && b[at + 1] > 0 && b[at + 1] <= 33 && at + 2 + b[at + 1] <= b.length, 'Invalid passkey signature.'); return [big_(hexOf_(b.slice(at + 2, at + 2 + b[at + 1]))), at + 2 + b[at + 1]]; }
  TripCore.assert(b.length >= 8 && b[0] === 0x30 && b[1] === b.length - 2, 'Invalid passkey signature.');
  var r = int(2), s = int(r[1]); TripCore.assert(s[1] === b.length, 'Invalid passkey signature.'); return [r[0], s[0]];
}
function verifyP256_(xHex, yHex, message, signature) {
  var n = P256_.n, p = P256_.p, zero = BigInt(0), one = BigInt(1), x = big_(xHex), y = big_(yHex), rs = derSignature_(signature), r = rs[0], s = rs[1];
  if (!onCurve_(x, y) || r <= zero || r >= n || s <= zero || s >= n) return false;
  var e = big_(hexOf_(sha256Bytes_(message))), w = inv_(s, n), u1 = mod_(e * w, n), u2 = r * w % n;
  var G = [P256_.gx, P256_.gy, one], Q = [x, y, one], GQ = pAdd_(G, Q), R = [zero, one, zero];
  for (var i = 255; i >= 0; i--) {
    R = pDouble_(R); var k = BigInt(i), a = (u1 >> k) & one, c = (u2 >> k) & one;
    if (a === one && c === one) R = pAdd_(R, GQ); else if (a === one) R = pAdd_(R, G); else if (c === one) R = pAdd_(R, Q);
  }
  if (R[2] === zero) return false;
  var zi = inv_(R[2], p); return R[0] * (zi * zi % p) % p % n === r;
}
function passkeys_(user) { return credentials_(user).filter(function(part) { return part.indexOf('k1$') === 0; }).map(function(part) { var f = part.split('$'); return { id: f[1], x: f[2], y: f[3], createdAt: new Date(Number(f[4]) || 0).toISOString(), label: f[5] || 'Passkey' }; }); }
function passkeyList_(user) { return passkeys_(user).map(function(k) { return { id: k.id, label: k.label, createdAt: k.createdAt }; }); }
function rpHost_() { return String(props_().getProperty('FRONTEND_ORIGIN') || '').replace(/^https?:\/\//, '').replace(/[:/].*$/, ''); }
function clientData_(hex, type) {
  var raw = bytes_(hex, 2048); TripCore.assert(raw.every(function(b) { return b < 128; }), 'Invalid passkey data.');
  var data; try { data = JSON.parse(String.fromCharCode.apply(null, raw)); } catch (error) { throw new Error('Invalid passkey data.'); }
  TripCore.assert(data && data.type === type && !data.crossOrigin, 'Invalid passkey response.');
  TripCore.assert(data.origin === props_().getProperty('FRONTEND_ORIGIN'), 'This passkey belongs to a different website.');
  var challenge = b64urlBytes_(data.challenge); TripCore.assert(challenge.length === 24, 'Invalid passkey challenge.');
  var issued = 0; for (var i = 0; i < 8; i++) issued = issued * 256 + challenge[i];
  TripCore.assert(Math.abs(Date.now() - issued) <= PASSKEY_WINDOW_, 'That Face ID approval expired or this device’s clock is off. Check the date and time, then try again.');
  var key = 'PKUSED_' + digest_(data.challenge); TripCore.assert(!props_().getProperty(key), 'That Face ID approval was already used. Try again.');
  return { raw: raw, key: key };
}
function authData_(hex) {
  var a = bytes_(hex, 2048); TripCore.assert(a.length >= 37, 'Invalid passkey data.');
  TripCore.assert(hexOf_(a.slice(0, 32)) === digest_(rpHost_()), 'This passkey belongs to a different website.');
  TripCore.assert((a[32] & 1) && (a[32] & 4), 'Face ID, Touch ID or your device passcode must confirm it is you.');
  return a;
}
function usePasskeyChallenge_(key) {
  var store = props_(), all = store.getProperties(), now = Date.now();
  Object.keys(all).forEach(function(k) { if (k.indexOf('PKUSED_') === 0 && Number(all[k]) < now) store.deleteProperty(k); });
  store.setProperty(key, String(now + 2 * PASSKEY_WINDOW_));
}
function attempts_(id) {
  var key = 'ATTEMPT_' + (TripCore.MEMBERS.some(u => u.id === id) ? id : 'unknown'), state = JSON.parse(props_().getProperty(key) || '{"count":0,"until":0}');
  if (state.until < Date.now()) state = { count: 0, until: Date.now() + 15 * 60000 };
  TripCore.assert(state.count < 10, 'Too many attempts. Try again in 15 minutes.');
  return { fail: function() { state.count++; props_().setProperty(key, JSON.stringify(state)); }, clear: function() { props_().deleteProperty(key); } };
}
function passkeyLogin_(p, db) {
  var id = String(p.credentialId || ''); bytes_(id, 512);
  var owner = null, key = null;
  db.Users.forEach(function(u) { if (u.status === 'active') passkeys_(u).forEach(function(k) { if (equal_(k.id, id)) { owner = u; key = k; } }); });
  var tries = attempts_(owner ? owner.id : '');
  try {
    TripCore.assert(owner, 'This passkey is no longer set up for the trip. Sign in with your password or PIN.');
    if (p.userHandle) TripCore.assert(p.userHandle === hexOf_(owner.id.split('').map(function(c) { return c.charCodeAt(0); })), 'This passkey belongs to a different traveler.');
    var client = clientData_(p.clientDataJSON, 'webauthn.get'), auth = authData_(p.authenticatorData);
    TripCore.assert(verifyP256_(key.x, key.y, auth.concat(sha256Bytes_(client.raw)), bytes_(String(p.signature || ''), 80)), 'Face ID could not be verified. Sign in with your password or PIN.');
    usePasskeyChallenge_(client.key);
  } catch (error) { tries.fail(); throw error; }
  tries.clear(); return startSession_(db, owner, 'Signed in with Face ID');
}
function passkeyRegister_(p, db, user) {
  var id = String(p.credentialId || ''); bytes_(id, 512);
  var mine = passkeys_(user); if (mine.some(function(k) { return k.id === id; })) return; // A retry after a timeout: already saved.
  TripCore.assert(Number(p.algorithm) === -7, 'This device offered a passkey type the trip does not support.');
  var client = clientData_(p.clientDataJSON, 'webauthn.create'), auth = authData_(p.authenticatorData);
  TripCore.assert((auth[32] & 64) && auth.length >= 55, 'Invalid passkey data.');
  var idLength = auth[53] * 256 + auth[54]; TripCore.assert(auth.length >= 55 + idLength && hexOf_(auth.slice(55, 55 + idLength)) === id, 'Invalid passkey data.');
  var spki = bytes_(String(p.publicKey || ''), 200);
  TripCore.assert(spki.length === 91 && hexOf_(spki.slice(0, 27)) === '3059301306072a8648ce3d020106082a8648ce3d03010703420004', 'Only P-256 passkeys are supported.');
  var x = hexOf_(spki.slice(27, 59)), y = hexOf_(spki.slice(59, 91)); TripCore.assert(onCurve_(big_(x), big_(y)), 'Invalid passkey key.');
  usePasskeyChallenge_(client.key);
  TripCore.assert(!db.Users.some(function(u) { return passkeys_(u).some(function(k) { return k.id === id; }); }), 'This passkey is already in use.');
  TripCore.assert(mine.length < PASSKEY_LIMIT_, 'Face ID can be set up on up to ' + PASSKEY_LIMIT_ + ' devices. Remove one first.');
  var label = String(p.label || '').replace(/[^A-Za-z0-9 .'()-]/g, '').trim().slice(0, 40) || 'Passkey';
  write_(db, 'Users', Object.assign({}, user, { codeHash: credentials_(user).concat(['k1$' + id + '$' + x + '$' + y + '$' + Date.now() + '$' + label]).join('|'), updatedAt: now_() }));
  audit_(db, user, 'Set up Face ID sign-in', user.id, {}, null, null, [user.id]);
}
function withoutPasskeys_(user, id) { return credentials_(user).filter(function(part) { return part.indexOf('k1$') !== 0 || (id && part.split('$')[1] !== id); }); }
function login_(payload, db) {
  var id = TripCore.text(payload.userId, 40); var key = 'ATTEMPT_' + (TripCore.MEMBERS.some(u => u.id === id) ? id : 'unknown');
  var attempts = JSON.parse(props_().getProperty(key) || '{"count":0,"until":0}');
  if (attempts.until < Date.now()) attempts = { count: 0, until: Date.now() + 15 * 60000 };
  TripCore.assert(attempts.count < 10, 'Too many attempts. Try again in 15 minutes.');
  var user = db.Users.find(u=>u.id === id && u.status === 'active');
  var code = String(payload.code || '').trim(), method=payload.method||'password';
  TripCore.assert(method==='password'||method==='pin','Choose Password or PIN.');
  if (!user || code.length !== 64 || !(method==='pin'?matchesPin_(user,code):matchesCode_(user, code))) { attempts.count++; props_().setProperty(key, JSON.stringify(attempts)); throw new Error('The account or access code is incorrect.'); }
  props_().deleteProperty(key);
  return startSession_(db, user, 'Signed in');
}
function startSession_(db, user, label) {
  var id = user.id; var all = props_().getProperties(); var sessions = [];
  Object.keys(all).filter(k=>k.startsWith('SESSION_')).forEach(k => { var s=JSON.parse(all[k]); if(s.expires < Date.now()) props_().deleteProperty(k); else if(s.userId === id) sessions.push({key:k, expires:s.expires}); });
  sessions.sort((a,b)=>a.expires-b.expires).slice(0, Math.max(0, sessions.length - 4)).forEach(s=>props_().deleteProperty(s.key));
  var token = secret_(); props_().setProperty('SESSION_' + digest_(token), JSON.stringify({ userId: id, expires: Date.now() + 8*60*60000 }));
  audit_(db, user, label, user.id, {}, null, null, [user.id]); commit_(db);
  return { token, data: snapshot_(db, user) };
}
function visible_(r, user) { return !r.deleted && (r.ownerId === user.id || (r.sharedWith || []).includes(user.id)); }
function snapshot_(db, user) {
  var expenses = db.Expenses.filter(e=>!e.deleted);
  var versions = Object.fromEntries(expenses.map(e=>[e.id,e.version]));
  var documents = db.Documents.filter(d=>visible_(d,user)); var flights = db.Flights.filter(f=>visible_(f,user));
  var allowed = new Set([...expenses,...documents,...flights,...db.Settlements].map(x=>x.id));
  var current = db.Users.find(u=>u.id === user.id) || user;
  return { me: { id:user.id,name:user.name,role:user.role,passkeys:passkeyList_(current) }, members: db.Users.map(u=>({id:u.id,name:u.name})), expenses: expenses.map(clean_), splits: db.ExpenseSplits.filter(s=>versions[s.expenseId] === s.version).map(clean_), settlements: db.Settlements.map(clean_), documents: documents.map(clean_), flights: flights.map(clean_), settings: clean_(db.TripSettings[0]), notifications: db.AuditLog.filter(a => (a.audience || []).includes(user.id) && (allowed.has(a.entityId) || a.actorId === user.id)).slice(-60).reverse().map(a=>({id:a.id,actorId:a.actorId,action:a.action,entityId:a.entityId,createdAt:a.createdAt})), syncedAt: now_() };
}
function existing_(db, table, payload, user, admin) {
  var record = db[table].find(x=>x.id === payload.id && !x.deleted);
  TripCore.assert(record && (record.ownerId === user.id || (admin && user.role === 'admin')), 'You do not have permission to change this record.');
  TripCore.assert(record.version === Number(payload.version), 'This record changed. Refresh and reopen it before saving.'); return record;
}
function base_(old, user) { var time=now_(); return { id: old ? old.id : uuid_(), ownerId: old ? old.ownerId : user.id, version: old ? old.version + 1 : 1, deleted: false, createdAt: old ? old.createdAt : time, updatedAt: time }; }
function flight_(p) {
  ['departureAt','arrivalAt'].forEach(k => { TripCore.assert(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(p[k]), 'Enter departure and arrival local times.'); TripCore.date(p[k].slice(0,10)); TripCore.assert(+p[k].slice(11,13)<24 && +p[k].slice(14)<60,'Invalid flight time.'); });
  // Explicit UTC offsets remove ambiguity when flights cross time zones or midnight.
  ['departureZone','arrivalZone'].forEach(k => TripCore.assert(/^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(p[k]), 'Enter time zones as UTC offsets, for example +07:00.'));
  TripCore.assert(Date.parse(p.arrivalAt+p.arrivalZone) > Date.parse(p.departureAt+p.departureZone), 'Arrival must be later than departure, including time zones.');
  return { airline:TripCore.text(p.airline,80),number:TripCore.text(p.number,20),departure:TripCore.text(p.departure,60),arrival:TripCore.text(p.arrival,60),departureAt:p.departureAt,arrivalAt:p.arrivalAt,departureZone:p.departureZone,arrivalZone:p.arrivalZone,pnr:TripCore.text(p.pnr,50,false),passengers:TripCore.members(p.passengers),sharedWith:Array.isArray(p.sharedWith) && !p.sharedWith.length ? [] : TripCore.members(p.sharedWith),baggage:TripCore.text(p.baggage,200,false),terminal:TripCore.text(p.terminal,100,false),bookingUrl:TripCore.url(p.bookingUrl),checkinUrl:TripCore.url(p.checkinUrl),notes:TripCore.text(p.notes,2000,false),reminder:TripCore.text(p.reminder,200,false) };
}
function document_(p) {
  TripCore.assert(['file','note','checklist','link','contact','activity'].includes(p.kind), 'Choose a valid vault item type.');
  return { title:TripCore.text(p.title,100),kind:p.kind,category:TripCore.text(p.category,50),notes:TripCore.text(p.notes,2000,false),url:TripCore.url(p.url),date:p.date ? TripCore.date(p.date) : '',checked:!!p.checked,sharedWith:Array.isArray(p.sharedWith) && !p.sharedWith.length ? [] : TripCore.members(p.sharedWith),expenseId:TripCore.text(p.expenseId,80,false),flightId:TripCore.text(p.flightId,80,false) };
}
function upload_(p) {
  TripCore.assert(p && typeof p.base64 === 'string' && p.base64.length <= 6990508 && /^[A-Za-z0-9+/]*={0,2}$/.test(p.base64), 'Invalid file or file exceeds 5 MB.');
  var bytes = Utilities.base64Decode(p.base64); var u = bytes.map(b=>(b+256)%256);
  TripCore.assert(bytes.length > 0 && bytes.length <= 5*1024*1024, 'File must be between 1 byte and 5 MB.');
  var allowed = { 'application/pdf':u.slice(0,5).join(',')==='37,80,68,70,45', 'image/png':u.slice(0,8).join(',')==='137,80,78,71,13,10,26,10', 'image/jpeg':u[0]===255 && u[1]===216 && u[2]===255, 'image/webp':String.fromCharCode(...u.slice(0,4))==='RIFF' && String.fromCharCode(...u.slice(8,12))==='WEBP', 'text/plain':!u.includes(0), 'text/csv':!u.includes(0) };
  TripCore.assert(allowed[p.mimeType], 'Supported files: valid PDF, PNG, JPEG, WebP, TXT and CSV.');
  var filename = TripCore.text(p.filename,150).replace(/[\\/\x00-\x1f]/g,'_');
  var extensions = {'application/pdf':['pdf'],'image/png':['png'],'image/jpeg':['jpg','jpeg'],'image/webp':['webp'],'text/plain':['txt'],'text/csv':['csv']};
  TripCore.assert(extensions[p.mimeType].includes(filename.split('.').pop().toLowerCase()), 'The filename extension must match the file type.');
  var file = DriveApp.getFolderById(props_().getProperty('DRIVE_FOLDER_ID')).createFile(Utilities.newBlob(bytes,p.mimeType,filename));
  return { driveId:file.getId(),mimeType:p.mimeType,filename,size:bytes.length };
}
function rpc(request) {
  var lock = LockService.getScriptLock(); var uploaded = null; var commitStarted = false;
  try {
    TripCore.assert(request && typeof request === 'object', 'Invalid request.');
    TripCore.assert(lock.tryLock(20000), 'The trip is busy. Please try again.');
    var db=db_(), p=request.payload || {}, action=request.action;
    if(action==='authInfo') {
      var candidate=db.Users.find(u=>u.id===p.userId && u.status==='active');
      var pieces=String(candidate ? (credentials_(candidate).find(part=>p.method==='pin'?part.indexOf('n1$')===0:part.indexOf('c$')!==0&&part.indexOf('n1$')!==0&&part.indexOf('k1$')!==0)||'') : '').split('$');
      return {ok:true,result:{salt:(pieces[0]==='p1'||pieces[0]==='n1')?pieces[1]:''}};
    }
    if(action==='login') return {ok:true,result:login_(p,db)};
    if(action==='passkeyLogin') return {ok:true,result:passkeyLogin_(p,db)};
    var user=session_(request.token,db);
    if(action==='load') return {ok:true,result:snapshot_(db,user)};
    if(action==='adminReport') {
      TripCore.assert(user.role === 'admin', 'Only the trip admin can view individual financial reports.');
      var report = snapshot_(db,user);
      report.adminMembers = db.Users.map(u=>({id:u.id,name:u.name,role:u.role,status:u.status,passkeys:passkeys_(u).length}));
      return {ok:true,result:report};
    }
    if(action==='logout') { props_().deleteProperty('SESSION_'+digest_(request.token)); return {ok:true,result:{}}; }
    if(action==='download') {
      var doc=db.Documents.find(d=>d.id===p.id && visible_(d,user) && d.driveId);
      TripCore.assert(doc,'This file is unavailable or private.'); var blob=DriveApp.getFileById(doc.driveId).getBlob();
      return {ok:true,result:{base64:Utilities.base64Encode(blob.getBytes()),mimeType:doc.mimeType,filename:doc.filename}};
    }
    TripCore.assert(typeof request.requestId==='string' && /^[a-zA-Z0-9-]{20,80}$/.test(request.requestId),'A unique request ID is required.');
    if(action==='changePassword'||action==='changePin') {
      var attemptKey='PASSWORD_ATTEMPT_'+user.id;
      var tries=JSON.parse(props_().getProperty(attemptKey)||'{"count":0,"until":0}');
      if(tries.until<Date.now()) tries={count:0,until:Date.now()+15*60000};
      TripCore.assert(tries.count<10,'Too many attempts. Try again in 15 minutes.');
      if(typeof p.currentCode!=='string' || !/^[a-f0-9]{64}$/.test(p.currentCode) || !matchesCode_(user,p.currentCode)) {
        tries.count++;props_().setProperty(attemptKey,JSON.stringify(tries));throw new Error('Your current password or access code is incorrect.');
      }
      TripCore.assert(typeof p.newCode==='string' && /^[a-f0-9]{64}$/.test(p.newCode) && typeof p.salt==='string' && /^[a-f0-9]{64}$/.test(p.salt),'Invalid password update.');
      TripCore.assert(p.newCode!==p.currentCode,'Choose a different password.');
      var credentialParts=credentials_(user), updatedCode=action==='changePin'?credentialParts.filter(part=>part.indexOf('n1$')!==0).concat(['n1$'+p.salt+'$'+hashCode_(p.newCode)]).join('|'):['p1$'+p.salt+'$'+hashCode_(p.newCode)].concat(credentialParts.filter(part=>part.indexOf('n1$')===0||part.indexOf('k1$')===0)).join('|');
      var changed=Object.assign({},user,{codeHash:updatedCode,updatedAt:now_()});
      write_(db,'Users',changed);
      // Password material is deliberately excluded from the audit request and records.
      audit_(db,user,action==='changePin'?'Changed PIN':'Changed password',user.id,{},null,null,[user.id]);
      commitStarted=true;commit_(db);
      var sessions=props_().getProperties();
      Object.keys(sessions).filter(k=>k.startsWith('SESSION_')).forEach(k=>{if(JSON.parse(sessions[k]).userId===user.id)props_().deleteProperty(k);});
      props_().deleteProperty(attemptKey);props_().deleteProperty('ATTEMPT_'+user.id);
      return {ok:true,result:action==='changePin'?{pinChanged:true}:{passwordChanged:true}};
    }
    // Passwords are never recoverable. The admin can add one fresh access code next to a traveler's own
    // password; it is returned once to the admin's browser and never stored or logged in readable form.
    if(action==='adminResetCode') {
      TripCore.assert(user.role==='admin','Only the trip admin can reset access codes.');
      var target=db.Users.find(u=>u.id===p.userId && u.status==='active');
      TripCore.assert(target,'Choose an active traveler.');
      TripCore.assert(target.id!==user.id,'Use Change password for your own account.');
      var freshCode=secret_();
      // Keep the traveler's own password; a newer reset replaces any earlier admin-issued code.
      var kept=credentials_(target).filter(part=>part.indexOf('c$')!==0);
      write_(db,'Users',Object.assign({},target,{codeHash:kept.concat(['c$'+hashCode_(freshCode)]).join('|'),updatedAt:now_()}));
      audit_(db,user,'Reset an access code',target.id,{},null,null,[user.id,target.id]);
      commitStarted=true;commit_(db);
      // Their password still works, so existing sessions stay signed in; only the lockout counters are cleared.
      props_().deleteProperty('ATTEMPT_'+target.id);props_().deleteProperty('PASSWORD_ATTEMPT_'+target.id);
      return {ok:true,result:{userId:target.id,code:freshCode}};
    }
    if(action==='passkeyRegister') { passkeyRegister_(p,db,user); commitStarted=true;commit_(db); return {ok:true,result:snapshot_(db,user)}; }
    if(action==='passkeyRemove') {
      var keptParts=withoutPasskeys_(user,String(p.credentialId||''));
      TripCore.assert(keptParts.length<credentials_(user).length,'That Face ID sign-in was already removed.');
      write_(db,'Users',Object.assign({},user,{codeHash:keptParts.join('|'),updatedAt:now_()}));
      audit_(db,user,'Removed Face ID sign-in',user.id,{},null,null,[user.id]);
      commitStarted=true;commit_(db); return {ok:true,result:snapshot_(db,user)};
    }
    // A lost or shared phone: the admin removes every passkey of another traveler. Their password and PIN keep working.
    if(action==='adminClearPasskeys') {
      TripCore.assert(user.role==='admin','Only the trip admin can remove another traveler’s Face ID.');
      var holder=db.Users.find(u=>u.id===p.userId && u.status==='active');
      TripCore.assert(holder && holder.id!==user.id,'Choose another active traveler. Remove your own Face ID in My account.');
      var removed=passkeys_(holder).length; TripCore.assert(removed>0,'This traveler has no Face ID sign-in to remove.');
      write_(db,'Users',Object.assign({},holder,{codeHash:withoutPasskeys_(holder,'').join('|'),updatedAt:now_()}));
      audit_(db,user,'Removed a traveler’s Face ID sign-in',holder.id,{},null,null,[user.id,holder.id]);
      commitStarted=true;commit_(db); return {ok:true,result:{userId:holder.id,removed:removed}};
    }
    var previous=db.AuditLog.find(a=>a.actorId===user.id && a.requestId===request.requestId);
    if(previous) { TripCore.assert(previous.requestHash===digest_(JSON.stringify({action:request.action,payload:request.payload})), 'This request ID was already used for different data.'); return {ok:true,result:Object.assign(snapshot_(db,user), {savedId:previous.entityId})}; }
    var old=null, record=null, table='', label='', audience=null;
    if(action==='saveExpense') {
      old=p.id ? existing_(db,'Expenses',p,user,true) : null;
      var validated=TripCore.expense(p); var splits=validated.splits; delete validated.splits;
      record=Object.assign({},validated,base_(old,user)); table='Expenses';label=old?'Updated an expense':'Added an expense';
      splits.forEach(s=>write_(db,'ExpenseSplits',Object.assign({},s,{id:uuid_(),expenseId:record.id,version:record.version,createdAt:now_(),updatedAt:now_()})));
    } else if(action==='saveFlight') {
      old=p.id ? existing_(db,'Flights',p,user,false):null; record=Object.assign({},flight_(p),base_(old,user));table='Flights';label=old?'Updated a flight':'Shared a flight';audience=[...new Set([user.id,...record.sharedWith])];
    } else if(action==='saveDocument') {
      old=p.id ? existing_(db,'Documents',p,user,false):null; record=Object.assign({},old || {},document_(p),base_(old,user));table='Documents';label=old?'Updated a vault item':'Shared a vault item';audience=[...new Set([user.id,...record.sharedWith])];
      if(record.expenseId) TripCore.assert(db.Expenses.some(e=>e.id===record.expenseId && !e.deleted),'Linked expense is unavailable.');
      if(record.flightId) TripCore.assert(db.Flights.some(f=>f.id===record.flightId && visible_(f,user)),'Linked flight is unavailable.');
      TripCore.assert(!p.file || !old,'Upload a replacement as a new vault item.');
      if(p.file) { uploaded=upload_(p.file);Object.assign(record,uploaded); }
      TripCore.assert(record.kind!=='file' || record.driveId,'Attach a file.');
    } else if(action==='toggleChecklist') {
      old=db.Documents.find(d=>d.id===p.id && visible_(d,user) && d.kind==='checklist'); TripCore.assert(old,'Checklist is unavailable.');
      TripCore.assert(old.version===p.version,'This checklist changed. Refresh first.'); record=Object.assign({},old,{checked:!old.checked,version:old.version+1,updatedAt:now_()});table='Documents';label='Updated a checklist';audience=[...new Set([old.ownerId,...old.sharedWith])];
    } else if(action==='deleteExpense' || action==='deleteFlight' || action==='deleteDocument') {
      table={deleteExpense:'Expenses',deleteFlight:'Flights',deleteDocument:'Documents'}[action];old=existing_(db,table,p,user,table==='Expenses');record=Object.assign({},old,{deleted:true,version:old.version+1,updatedAt:now_()});label='Deleted '+(table==='Expenses'?'an expense':table==='Flights'?'a flight':'a vault item');audience=old.sharedWith ? [...new Set([old.ownerId,...old.sharedWith])] : null;
    } else if(action==='recordSettlement') {
      TripCore.assert(p.fromId===user.id && p.toId!==user.id && db.Users.some(u=>u.id===p.toId && u.status==='active'),'Only the sender can record a repayment.');
      var amount=TripCore.minor(p.amount,'INR');TripCore.assert(amount>0,'Enter a positive amount.');
      record=Object.assign(base_(null,user),{fromId:user.id,toId:p.toId,amountMinor:amount,date:TripCore.date(p.date),notes:TripCore.text(p.notes,1000,false),status:'pending'});table='Settlements';label='Recorded a repayment';
    } else if(action==='recordReceivedSettlement') {
      TripCore.assert(p.toId===user.id && p.fromId!==user.id && db.Users.some(u=>u.id===p.fromId && u.status==='active'),'Record only money received by your own account.');
      var receivedAmount=TripCore.minor(p.amount,'INR');TripCore.assert(receivedAmount>0,'Enter a positive amount.');
      record=Object.assign(base_(null,user),{fromId:p.fromId,toId:user.id,amountMinor:receivedAmount,date:TripCore.date(p.date),notes:TripCore.text(p.notes,1000,false),status:'confirmed'});table='Settlements';label='Recorded money received';
    } else if(action==='confirmSettlement' || action==='cancelSettlement') {
      old=db.Settlements.find(s=>s.id===p.id && s.status==='pending');TripCore.assert(old && old.version===p.version,'Repayment is unavailable or changed.');
      TripCore.assert(action==='confirmSettlement' ? old.toId===user.id : (old.fromId===user.id || old.toId===user.id),'You cannot change this repayment.');record=Object.assign({},old,{status:action==='confirmSettlement'?'confirmed':'cancelled',version:old.version+1,updatedAt:now_()});table='Settlements';label=action==='confirmSettlement'?'Confirmed a repayment':'Cancelled a repayment';
    } else if(action==='saveSettings') {
      TripCore.assert(user.role==='admin','Only the trip admin can update settings.');old=db.TripSettings[0];TripCore.assert(old.version===p.version,'Settings changed. Refresh first.');
      var rates={INR:'1'};Object.keys(TripCore.CURRENCIES).filter(c=>c!=='INR').forEach(c=>{var rate=String(p.rates[c] || '');TripCore.assert(TripCore.decimal(rate,8)>0,'Every exchange rate must be positive.'); rates[c]=rate;});
      var start=p.startDate?TripCore.date(p.startDate):'',end=p.endDate?TripCore.date(p.endDate):'';TripCore.assert(!start || !end || end>=start,'Trip end must follow its start.');
      record={...old,name:TripCore.text(p.name,100),startDate:start,endDate:end,budgetMinor:TripCore.minor(p.budget,'INR'),rates,version:old.version+1,updatedAt:now_()};table='TripSettings';label='Updated trip settings';
    } else throw new Error('Unknown operation.');
    write_(db,table,record); audit_(db,user,label,record.id,request,old,record,audience);
    commitStarted=true;commit_(db);
    // A timeout during the atomic Sheets request has an ambiguous outcome. Keep the
    // uploaded file so a successful commit never points at a trashed attachment.
    return {ok:true,result:Object.assign(snapshot_(db,user), {savedId:record.id})};
  } catch(error) {
    if(uploaded && !commitStarted) { try { DriveApp.getFileById(uploaded.driveId).setTrashed(true); } catch(ignore) {} }
    console.error(String(error)); return {ok:false,error: error.message || 'The request failed. Please try again.'};
  } finally { if(lock.hasLock()) lock.releaseLock(); }
}
