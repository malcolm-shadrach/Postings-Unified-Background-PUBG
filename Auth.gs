/**
 * Auth module (module = "auth")
 *
 * Staff sign in once (email + PIN) and receive a signed session token that the
 * router checks on every protected request. The PIN is never stored in the
 * browser and never sent again after login.
 *
 * STAFF tab (created by setupAuth):
 *   Name | Email | Designation | PIN Hash | Admin | Active | Note | Attendance
 *   Everyone (faculty, PGs, interns) lives in this one list. Attendance = Yes means the person
 *   records attendance; the column is added by setupAttendance() on existing sheets.
 *   - PIN Hash is HMAC-SHA256(PEPPER, email|pin). The pepper lives in Script
 *     Properties, so people who can only view the sheet cannot read or brute-force PINs.
 *   - Admin = Yes   makes the person an admin.   Active = No   blocks sign-in.
 *   - Use the "SRRC Staff" menu in the spreadsheet to issue or reset PINs.
 *
 * Session token: base64url(payload) + "." + base64url(HMAC-SHA256(SECRET, payload)),
 * payload = { e: email, x: expiry-ms }. Stateless; "Sign everyone out" rotates SECRET.
 * Active/Admin are re-read from the STAFF tab on every request (cached ~2 min),
 * so deactivating someone takes effect within about two minutes.
 */

var AUTH = {
  STAFF_TAB: 'STAFF',
  HEADERS: ['Name', 'Email', 'Designation', 'PIN Hash', 'Admin', 'Active', 'Note', 'Attendance'],
  PEPPER_PROP: 'AUTH_PEPPER',
  SECRET_PROP: 'AUTH_SECRET',
  PIN_PATTERN: /^\d{4,8}$/,
  MAX_FAILS: 5,
  LOCK_SECONDS: 900,
  SESSION_DAYS: 14,
  STAFF_CACHE_KEY: 'auth:staff:v1',
  STAFF_CACHE_SECONDS: 120,
  ACTIVE_WINDOW_DAYS: 60,
  LOG_TAB: 'PATIENT - LOG'
};

/* ================================== Entry point ================================== */

function handleAuth_(action, body, method) {
  requirePost_(method);
  switch (String(action || '')) {
    case 'login':
      return authLogin_(body);
    case 'me':
      return { ok: true, user: publicUser_(requireUser_(body)) };
    case 'adminList':
      return authAdminListUsers_(requireUser_(body));
    case 'adminResetPin':
      return authAdminResetPin_(body, requireUser_(body));
    default:
      throw new ApiError('BAD_REQUEST', 'Unknown auth action.');
  }
}

function authAdminListUsers_(user) {
  requireAdmin_(user);
  return {
    ok: true,
    users: authReadStaff_().map(authAdminPublicUser_)
  };
}

function authAdminResetPin_(body, user) {
  requireAdmin_(user);
  var email = String(body.email || '').trim().toLowerCase();
  var pin = String(body.pin === undefined || body.pin === null ? '' : body.pin).trim();
  if (!email) throw new ApiError('VALIDATION', 'Select a registered user.');
  if (!AUTH.PIN_PATTERN.test(pin)) throw new ApiError('VALIDATION', 'The PIN must be 4 to 8 digits.');

  return withLock_(function () {
    var sheet = authStaffSheet_();
    var values = sheet.getDataRange().getValues();
    var c = authCols_(values[0]);
    var match = -1;
    for (var r = 1; r < values.length; r++) {
      if (String(values[r][c.email] || '').trim().toLowerCase() !== email) continue;
      if (match >= 0) throw new ApiError('CONFIG', 'This email is listed more than once in the STAFF tab.');
      match = r;
    }
    if (match < 0) throw new ApiError('NOT_FOUND', 'The selected user is no longer registered.');

    sheet.getRange(match + 1, c.hash + 1).setValue(authPinHash_(email, pin, authProp_(AUTH.PEPPER_PROP)));
    SpreadsheetApp.flush();
    authClearStaffCache_();
    return { ok: true, email: email };
  });
}

function authLogin_(body) {
  var email = String(body.email || '').trim().toLowerCase();
  var pin = String(body.pin === undefined || body.pin === null ? '' : body.pin).trim();
  if (!email || !pin) throw new ApiError('AUTH', 'Enter your registered email and PIN.');

  var pepper = authProp_(AUTH.PEPPER_PROP);
  var cache = CacheService.getScriptCache();
  var failKey = 'auth:fail:' + authHmacHex_(pepper, 'fail|' + email);
  var fails = Number(cache.get(failKey) || 0);
  if (fails >= AUTH.MAX_FAILS) {
    throw new ApiError('LOCKED', 'Too many wrong attempts. Try again in 15 minutes or ask an admin.');
  }

  var staff = authFindStaff_(email);
  var good = !!staff && staff.active && !!staff.hash && AUTH.PIN_PATTERN.test(pin) &&
    authSafeEq_(staff.hash, authPinHash_(email, pin, pepper));
  if (!good) {
    cache.put(failKey, String(fails + 1), AUTH.LOCK_SECONDS);
    throw new ApiError('AUTH', 'Email or PIN not recognised.');
  }
  cache.remove(failKey);

  var expiresAt = Date.now() + AUTH.SESSION_DAYS * 24 * 3600 * 1000;
  var token = authSign_({ e: email, x: expiresAt }, authProp_(AUTH.SECRET_PROP));
  return { ok: true, token: token, expiresAt: expiresAt, user: publicUser_(staff) };
}

/**
 * Returns the signed-in staff record for a request body, or throws AUTH.
 * Used by the router for every protected module.
 */
function requireUser_(body) {
  var token = String(body && body.token ? body.token : '');
  var payload = authVerify_(token, authProp_(AUTH.SECRET_PROP), Date.now());
  if (!payload) throw new ApiError('AUTH', 'Session expired. Please sign in again.');
  var staff = authFindStaff_(payload.e);
  if (!staff || !staff.active) throw new ApiError('AUTH', 'This account is no longer active.');
  return staff;
}

function requireAdmin_(user) {
  if (!user || !user.admin) throw new ApiError('FORBIDDEN', 'Only admins can do this.');
}

function publicUser_(u) {
  return { name: u.name, email: u.email, designation: u.designation, admin: u.admin, attendance: !!u.attendance };
}

function authAdminPublicUser_(u) {
  return { name: u.name, email: u.email, designation: u.designation, admin: u.admin, active: u.active };
}

/* ================================= Crypto helpers ================================= */

function authHex_(bytes) {
  return bytes.map(function (b) { return ((b & 0xff) + 0x100).toString(16).slice(1); }).join('');
}

function authHmacHex_(key, message) {
  return authHex_(Utilities.computeHmacSha256Signature(message, key));
}

/** Salted PIN hash. The email is part of the message, so equal PINs give different hashes. */
function authPinHash_(email, pin, pepper) {
  return authHmacHex_(pepper, String(email).trim().toLowerCase() + '|' + String(pin));
}

function authSafeEq_(a, b) {
  a = String(a);
  b = String(b);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function authSign_(payload, secret) {
  var p = Utilities.base64EncodeWebSafe(JSON.stringify(payload));
  var sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(p, secret));
  return p + '.' + sig;
}

/** Returns the payload if the token is genuine and unexpired, otherwise null. */
function authVerify_(token, secret, nowMs) {
  var parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  var expected = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], secret));
  if (!authSafeEq_(expected, parts[1])) return null;
  try {
    var payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    if (!payload || typeof payload.e !== 'string' || typeof payload.x !== 'number' || payload.x <= nowMs) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

function authProp_(name) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new ApiError('SETUP', 'Sign-in is not set up yet. Run setupAuth() once in Apps Script.');
  return v;
}

function authRandomSecret_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function authRandomPin_() {
  var n = parseInt(Utilities.getUuid().replace(/-/g, '').slice(0, 8), 16) % 10000;
  return ('000' + n).slice(-4);
}

/* ================================== Staff access ================================== */

function authCols_(header) {
  var c = {
    name: findCol_(header, 'Name'), email: findCol_(header, 'Email'), designation: findCol_(header, 'Designation'),
    hash: findCol_(header, 'PIN Hash'), admin: findCol_(header, 'Admin'), active: findCol_(header, 'Active'),
    attendance: findCol_(header, 'Attendance'), note: findCol_(header, 'Note')
  };
  ['name', 'email', 'designation', 'hash'].forEach(function (k) {
    if (c[k] < 0) throw new ApiError('SETUP', 'The STAFF tab is missing the "' + k + '" column.');
  });
  return c;
}

function authStaffSheet_() {
  var sheet = bound_().getSheetByName(AUTH.STAFF_TAB);
  if (!sheet) throw new ApiError('SETUP', 'The STAFF tab was not found. Run setupAuth() once.');
  return sheet;
}

function authReadStaff_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(AUTH.STAFF_CACHE_KEY);
  if (hit) return JSON.parse(hit);

  var values = authStaffSheet_().getDataRange().getValues();
  var c = authCols_(values[0]);
  var list = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var email = String(row[c.email] || '').trim().toLowerCase();
    if (!email) continue;
    list.push({
      name: String(row[c.name] || '').trim(),
      email: email,
      designation: String(row[c.designation] || '').trim(),
      hash: String(row[c.hash] || '').trim(),
      admin: c.admin >= 0 && String(row[c.admin]).trim().toLowerCase() === 'yes',
      active: c.active < 0 || String(row[c.active]).trim().toLowerCase() !== 'no',
      attendance: c.attendance >= 0 && String(row[c.attendance]).trim().toLowerCase() === 'yes'
    });
  }
  cache.put(AUTH.STAFF_CACHE_KEY, JSON.stringify(list), AUTH.STAFF_CACHE_SECONDS);
  return list;
}

function authFindStaff_(email) {
  var key = String(email || '').trim().toLowerCase();
  var matches = authReadStaff_().filter(function (s) { return s.email === key; });
  if (matches.length > 1) {
    throw new ApiError('CONFIG', 'This email is listed more than once in the STAFF tab. Ask an admin to fix it.');
  }
  return matches[0] || null;
}

function authClearStaffCache_() {
  CacheService.getScriptCache().remove(AUTH.STAFF_CACHE_KEY);
}

/* =================================== Admin menu =================================== */

function authAddMenu_() {
  SpreadsheetApp.getUi().createMenu('SRRC Staff')
    .addItem('Issue PINs to staff without one', 'issueMissingPins')
    .addItem('Set PIN for the selected STAFF row', 'setPinForSelectedRow')
    .addItem('Import students into STAFF', 'importStudentsToStaff')
    .addSeparator()
    .addItem('Sign everyone out', 'signEveryoneOut')
    .addToUi();
}

function authEsc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Generates a random PIN for every active staff row that has none, and shows the PINs once. */
function issueMissingPins() {
  var ui = SpreadsheetApp.getUi();
  var sheet = authStaffSheet_();
  var values = sheet.getDataRange().getValues();
  var c = authCols_(values[0]);
  var pepper = authProp_(AUTH.PEPPER_PROP);
  var lines = [];

  for (var r = 1; r < values.length; r++) {
    var email = String(values[r][c.email] || '').trim().toLowerCase();
    if (!email) continue;
    if (c.active >= 0 && String(values[r][c.active]).trim().toLowerCase() === 'no') continue;
    if (String(values[r][c.hash] || '').trim()) continue;
    var pin = authRandomPin_();
    sheet.getRange(r + 1, c.hash + 1).setValue(authPinHash_(email, pin, pepper));
    lines.push(authEsc_(values[r][c.name] || '(no name)') + '  |  ' + authEsc_(email) + '  |  PIN ' + pin);
  }
  SpreadsheetApp.flush();
  authClearStaffCache_();

  if (!lines.length) {
    ui.alert('Nobody needs a PIN', 'Every active staff row already has a PIN.', ui.ButtonSet.OK);
    return;
  }
  var html = HtmlService.createHtmlOutput(
    '<p style="font-family:Arial">Copy these now. They are not stored anywhere and cannot be shown again.</p>' +
    '<pre style="font-size:13px;white-space:pre-wrap">' + lines.join('\n') + '</pre>'
  ).setWidth(520).setHeight(320);
  ui.showModalDialog(html, 'New PINs (shown once)');
}

/** Sets a PIN you type for the STAFF row that is currently selected. */
function setPinForSelectedRow() {
  var ui = SpreadsheetApp.getUi();
  var sheet = authStaffSheet_();
  if (SpreadsheetApp.getActiveSheet().getName() !== AUTH.STAFF_TAB) {
    ui.alert('Open the STAFF tab and select a person\'s row first.');
    return;
  }
  var row = sheet.getActiveRange().getRow();
  if (row < 2) {
    ui.alert('Select a person\'s row, not the header.');
    return;
  }
  var c = authCols_(sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]);
  var email = String(sheet.getRange(row, c.email + 1).getValue() || '').trim().toLowerCase();
  if (!email) {
    ui.alert('That row has no email.');
    return;
  }
  var resp = ui.prompt('Set PIN', 'New PIN for ' + email + ' (4 to 8 digits):', ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var pin = resp.getResponseText().trim();
  if (!AUTH.PIN_PATTERN.test(pin)) {
    ui.alert('The PIN must be 4 to 8 digits.');
    return;
  }
  sheet.getRange(row, c.hash + 1).setValue(authPinHash_(email, pin, authProp_(AUTH.PEPPER_PROP)));
  SpreadsheetApp.flush();
  authClearStaffCache_();
  ui.alert('PIN updated for ' + email + '.');
}

/** Rotates the session secret so every existing session stops working. */
function signEveryoneOut() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('Sign everyone out?', 'All staff will need to sign in again.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  PropertiesService.getScriptProperties().setProperty(AUTH.SECRET_PROP, authRandomSecret_());
  ui.alert('Done. Everyone has been signed out.');
}

/* ============================== Student import ============================== */

function authIsActiveFlag_(v) {
  return ['true', 'yes', 'active', '1'].indexOf(String(v === null || v === undefined ? '' : v).trim().toLowerCase()) >= 0;
}

/**
 * Pure: decides what the student import does.
 * @param {Array<{email:*, name:*, batch:*, active:boolean}>} students  rows of ATTENDANCE - STUDENTS LIST
 * @param {Array<string>} staffEmails  lower-case emails already in STAFF
 * @return {{add: Array<{name:string,email:string,designation:string}>, flag: Array<string>}}
 *   add  = people missing from STAFF; flag = people already in STAFF who must get Attendance = Yes
 */
function authPlanStudentImport_(students, staffEmails) {
  var have = {};
  staffEmails.forEach(function (e) { have[e] = true; });
  var seen = {};
  var add = [];
  var flag = [];
  students.forEach(function (s) {
    var email = String(s.email === null || s.email === undefined ? '' : s.email).trim().toLowerCase();
    if (!email || seen[email] || !s.active) return;
    seen[email] = true;
    if (have[email]) flag.push(email);
    else add.push({ name: String(s.name || '').trim(), email: email, designation: String(s.batch || '').trim() });
  });
  return { add: add, flag: flag };
}

/**
 * Copies active people from ATTENDANCE - STUDENTS LIST into STAFF (Attendance = Yes) and flags the
 * ones already in STAFF. Adds the Attendance column to STAFF if it is missing. Safe to re-run.
 * @return {{added:number, flagged:number}}
 */
function authImportStudents_() {
  var staffSheet = authStaffSheet_();
  var studentSheet = bound_().getSheetByName('ATTENDANCE - STUDENTS LIST');
  if (!studentSheet) throw new ApiError('SETUP', 'The "ATTENDANCE - STUDENTS LIST" tab was not found.');

  var header = staffSheet.getRange(1, 1, 1, staffSheet.getLastColumn()).getValues()[0];
  if (findCol_(header, 'Attendance') < 0) {
    staffSheet.getRange(1, header.length + 1).setValue('Attendance').setFontWeight('bold');
    header = staffSheet.getRange(1, 1, 1, staffSheet.getLastColumn()).getValues()[0];
  }
  var c = authCols_(header);
  var width = header.length;

  var staffVals = staffSheet.getDataRange().getValues();
  var rowOf = {};
  for (var r = 1; r < staffVals.length; r++) {
    var e = String(staffVals[r][c.email] || '').trim().toLowerCase();
    if (e) rowOf[e] = r + 1;
  }

  var students = studentSheet.getDataRange().getValues().slice(1).map(function (row) {
    return { email: row[0], name: row[1], batch: row[3], active: authIsActiveFlag_(row[4]) };
  });
  var plan = authPlanStudentImport_(students, Object.keys(rowOf));

  plan.flag.forEach(function (email) {
    staffSheet.getRange(rowOf[email], c.attendance + 1).setValue('Yes');
  });

  var rows = plan.add.map(function (st) {
    var row = [];
    for (var i = 0; i < width; i++) row.push('');
    row[c.name] = st.name;
    row[c.email] = st.email;
    row[c.designation] = st.designation;
    if (c.admin >= 0) row[c.admin] = 'No';
    if (c.active >= 0) row[c.active] = 'Yes';
    if (c.note >= 0) row[c.note] = 'Imported from ATTENDANCE - STUDENTS LIST';
    row[c.attendance] = 'Yes';
    return row;
  });
  if (rows.length) {
    var firstRow = staffSheet.getLastRow() + 1;
    var needed = firstRow + rows.length - 1;
    if (needed > staffSheet.getMaxRows()) staffSheet.insertRowsAfter(staffSheet.getMaxRows(), needed - staffSheet.getMaxRows());
    staffSheet.getRange(firstRow, 1, rows.length, width).setValues(rows);
  }
  SpreadsheetApp.flush();
  authClearStaffCache_();
  return { added: rows.length, flagged: plan.flag.length };
}

function authNotify_(title, message) {
  try {
    SpreadsheetApp.getUi().alert(title, message, SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) {
    Logger.log(title + ': ' + message);
  }
}

/** Menu item. Run it, then use "Issue PINs" so the new people get a PIN. */
function importStudentsToStaff() {
  var res = authImportStudents_();
  authNotify_('Students imported',
    res.added + ' added to STAFF, ' + res.flagged + ' already there and marked for attendance.\n\nNext: SRRC Staff > Issue PINs to staff without one.');
}

/* ======================================= Setup ======================================= */

/**
 * Run once from the editor. Safe to re-run: it never overwrites existing secrets or STAFF rows.
 *  - creates the pepper and session secret in Script Properties
 *  - creates the STAFF tab, seeded from the people who appear in PATIENT - LOG
 * Afterwards: open STAFF, set Admin = Yes for yourself, add anyone missing, fill blank emails,
 * then use SRRC Staff > Issue PINs.
 */
function setupAuth() {
  var props = PropertiesService.getScriptProperties();
  [AUTH.PEPPER_PROP, AUTH.SECRET_PROP].forEach(function (k) {
    if (!props.getProperty(k)) props.setProperty(k, authRandomSecret_());
  });

  var ss = bound_();
  var sheet = ss.getSheetByName(AUTH.STAFF_TAB) || ss.insertSheet(AUTH.STAFF_TAB);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, AUTH.HEADERS.length).setValues([AUTH.HEADERS]).setFontWeight('bold');
    sheet.getRange(1, 4).setNote('Managed by the SRRC Staff menu. Do not type PINs here.');
    sheet.setFrozenRows(1);
    sheet.getRange(2, 4, sheet.getMaxRows() - 1, 1).setNumberFormat('@');
    var rows = authSeedFromLog_();
    if (rows.length) sheet.getRange(2, 1, rows.length, AUTH.HEADERS.length).setValues(rows);
    Logger.log('STAFF tab created with ' + rows.length + ' people seeded from ' + AUTH.LOG_TAB + '.');
  } else {
    Logger.log('STAFF tab already has rows; left untouched.');
  }
  authClearStaffCache_();
  Logger.log('Auth ready. Next: set Admin = Yes for yourself in STAFF, then SRRC Staff > Issue PINs.');
}

function authSeedFromLog_() {
  var sheet = bound_().getSheetByName(AUTH.LOG_TAB);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var values = sheet.getDataRange().getValues();
  var h = values[0];
  var iT = findCol_(h, 'Timestamp'), iN = findCol_(h, 'Your Name'), iD = findCol_(h, 'Designation'), iE = findCol_(h, 'Email address');
  if (iT < 0 || iN < 0 || iD < 0 || iE < 0) return [];

  var latest = {};      // name -> {t, email, designation}
  var emailOwners = {}; // email -> {name: true}
  for (var r = 1; r < values.length; r++) {
    var name = String(values[r][iN] || '').trim();
    var email = String(values[r][iE] || '').trim().toLowerCase();
    if (!name) continue;
    var ts = values[r][iT];
    var t = ts instanceof Date ? ts.getTime() : 0;
    if (!latest[name] || t >= latest[name].t) {
      latest[name] = { t: t, email: email, designation: String(values[r][iD] || '').trim() };
    }
    if (email) {
      if (!emailOwners[email]) emailOwners[email] = {};
      emailOwners[email][name] = true;
    }
  }

  var cutoff = Date.now() - AUTH.ACTIVE_WINDOW_DAYS * 24 * 3600 * 1000;
  return Object.keys(latest).sort().map(function (name) {
    var rec = latest[name];
    var owners = Object.keys(emailOwners[rec.email] || {});
    var shared = rec.email && owners.length > 1;
    var others = owners.filter(function (n) { return n !== name; });
    return [
      name, shared ? '' : rec.email, rec.designation, '', 'No', rec.t >= cutoff ? 'Yes' : 'No',
      shared ? 'Email "' + rec.email + '" was also used by ' + others.join(', ') + '. Enter this person\'s own email.' : '',
      'No'
    ];
  });
}

/* ===================================== Self-test ===================================== */

/** Run from the editor: tests tokens, hashing and helpers. Writes nothing. */
function runAuthSelfTests() {
  var failures = [];
  function eq(label, actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      failures.push(label + ': expected ' + JSON.stringify(expected) + ' got ' + JSON.stringify(actual));
    }
  }

  var secret = 'secret-one';
  var token = authSign_({ e: 'a@b.c', x: 2000 }, secret);
  eq('token verifies', (authVerify_(token, secret, 1000) || {}).e, 'a@b.c');
  eq('token expired', authVerify_(token, secret, 3000), null);
  eq('token exactly at expiry is rejected', authVerify_(token, secret, 2000), null);
  eq('token wrong secret', authVerify_(token, 'other', 1000), null);

  var forged = authSign_({ e: 'admin@x.y', x: 9999999 }, 'attacker-secret');
  eq('forged token', authVerify_(forged, secret, 1000), null);
  var swapped = forged.split('.')[0] + '.' + token.split('.')[1];
  eq('payload swapped onto a real signature', authVerify_(swapped, secret, 1000), null);
  eq('garbage token', authVerify_('abc', secret, 1), null);
  eq('empty token', authVerify_('', secret, 1), null);
  eq('three-part token', authVerify_('a.b.c', secret, 1), null);

  var h1 = authPinHash_('A@b.c ', '1234', 'pepper');
  eq('hash ignores email case and spaces', h1, authPinHash_('a@b.c', '1234', 'pepper'));
  eq('hash is 64 hex chars', /^[0-9a-f]{64}$/.test(h1), true);
  eq('different pin, different hash', h1 === authPinHash_('a@b.c', '1235', 'pepper'), false);
  eq('different pepper, different hash', h1 === authPinHash_('a@b.c', '1234', 'other'), false);
  eq('different email, different hash', h1 === authPinHash_('z@b.c', '1234', 'pepper'), false);

  eq('safeEq same', authSafeEq_('abc', 'abc'), true);
  eq('safeEq differ', authSafeEq_('abc', 'abd'), false);
  eq('safeEq length', authSafeEq_('abc', 'abcd'), false);

  eq('pin 4 digits', AUTH.PIN_PATTERN.test('0420'), true);
  eq('pin 8 digits', AUTH.PIN_PATTERN.test('12345678'), true);
  eq('pin too short', AUTH.PIN_PATTERN.test('123'), false);
  eq('pin letters', AUTH.PIN_PATTERN.test('12a4'), false);
  var adminRecord = { name: 'Admin', email: 'admin@x.y', designation: 'Staff', hash: 'private-hash', admin: true, active: true };
  eq('admin user list omits PIN hash', authAdminPublicUser_(adminRecord), {
    name: 'Admin', email: 'admin@x.y', designation: 'Staff', admin: true, active: true
  });
  var forbidden = false;
  try { requireAdmin_({ admin: false }); } catch (e) { forbidden = e.code === 'FORBIDDEN'; }
  eq('staff cannot use admin actions', forbidden, true);

  eq('findCol first line', findCol_(['Assessment Findings\n[E.g. FIM]'], 'assessment findings'), 0);
  eq('findCol missing', findCol_(['Name'], 'Email'), -1);

  var plan = authPlanStudentImport_([
    { email: 'A@x.y ', name: 'Ann', batch: 'PG-2', active: true },
    { email: 'a@x.y', name: 'Ann again', batch: 'PG-2', active: true },
    { email: 'b@x.y', name: 'Bob', batch: 'Intern', active: true },
    { email: 'c@x.y', name: 'Cy', batch: 'Intern', active: false },
    { email: '', name: 'No email', batch: 'PG-1', active: true }
  ], ['b@x.y']);
  eq('import adds new people once', plan.add, [{ name: 'Ann', email: 'a@x.y', designation: 'PG-2' }]);
  eq('import flags existing staff', plan.flag, ['b@x.y']);
  eq('active flag true', authIsActiveFlag_('True'), true);
  eq('active flag false', authIsActiveFlag_('No'), false);

  if (failures.length) throw new Error('Self-tests failed:\n' + failures.join('\n'));
  Logger.log('All auth self-tests passed.');
}
