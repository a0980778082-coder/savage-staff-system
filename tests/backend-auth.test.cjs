'use strict';
// Isolated functional tests. All names, passwords, rows and sessions below are
// synthetic. No network connection or production spreadsheet is used.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../backend/AuthSecurity.gs'), 'utf8');
const headers = ['姓名', '密碼', '角色', '薪資類型', '月薪', '時薪', '責任獎金', '全勤獎金', '技術獎金', '勞保', '健保', '在職狀態', '員工編號'];
const adminName = '測試管理員';
const staffName = '測試員工';
const originalAdminPassword = 'OriginalTest42!';
const originalStaffPassword = '2468';
let passed = 0;

function fixture(options = {}) {
  const state = {
    now: Date.UTC(2026, 11, 20, 4, 0, 0), held: false, unavailable: false,
    failWrite: false, writes: 0, flushes: 0, hashCalls: 0,
    cache: new Map(), props: new Map(), maxColumns: options.maxColumns || 26, onHash: null,
    rows: [headers.slice(),
      [adminName, originalAdminPassword, 'admin', '月薪', 29800, 0, 100, 200, 300, 400, 500, '在職', 'TEST-A'],
      [staffName, originalStaffPassword, 'staff', '時薪', 0, 196, 10, 20, 30, 40, 50, '在職', 'TEST-S']]
  };
  if (options.extraFormula) {
    state.rows[0].push('既有公式');
    state.rows[1].push({formula: '=1+1', value: 2});
    state.rows[2].push({formula: '=2+2', value: 4});
  }
  const checkLock = () => assert.equal(state.held, true, 'Authentication persistence must be locked');
  function cell(row, column) { return (state.rows[row - 1] || [])[column - 1] ?? ''; }
  function valueOf(item) { return item && typeof item === 'object' && 'formula' in item ? item.value : item; }
  function writeCell(row, column, value) {
    while (state.rows.length < row) state.rows.push([]);
    const previous = cell(row, column);
    if (typeof value === 'string' && value.startsWith('=')) {
      state.rows[row - 1][column - 1] = {formula: value, value: previous && previous.value !== undefined ? previous.value : 0};
    } else state.rows[row - 1][column - 1] = value;
  }
  const sheet = {
    getLastColumn: () => Math.max(...state.rows.map(row => row.length)),
    getLastRow: () => state.rows.length,
    getMaxColumns: () => state.maxColumns,
    insertColumnAfter: column => { checkLock(); assert.equal(column, state.maxColumns); state.maxColumns++; },
    getRange(row, column, height = 1, width = 1) {
      return {
        getValues: () => Array.from({length: height}, (_, y) => Array.from({length: width}, (_, x) => valueOf(cell(row + y, column + x)))),
        getFormulas: () => Array.from({length: height}, (_, y) => Array.from({length: width}, (_, x) => {
          const c = cell(row + y, column + x); return c && typeof c === 'object' && c.formula || '';
        })),
        getValue: () => valueOf(cell(row, column)),
        setNumberFormat: () => { checkLock(); return this; },
        setValue(value) { checkLock(); if (state.failWrite) throw Error('SIMULATED_WRITE_FAILURE'); writeCell(row, column, value); state.writes++; return this; },
        setValues(values) {
          checkLock(); if (state.failWrite) throw Error('SIMULATED_WRITE_FAILURE');
          assert.equal(values.length, height);
          values.forEach((items, y) => { assert.equal(items.length, width); items.forEach((v, x) => writeCell(row + y, column + x, v)); });
          state.writes++; return this;
        }
      };
    }
  };
  const lock = {
    hasLock: () => state.held,
    tryLock: () => { if (state.unavailable) return false; assert.equal(state.held, false); state.held = true; return true; },
    releaseLock: () => { assert.equal(state.held, true); state.held = false; }
  };
  const cache = {
    get(key) { checkLock(); const item = state.cache.get(key); if (!item || item.until <= state.now) { state.cache.delete(key); return null; } return item.value; },
    put(key, value, seconds) { checkLock(); assert.ok(seconds > 0 && seconds <= 21600); state.cache.set(key, {value, until: state.now + seconds * 1000}); },
    remove(key) { checkLock(); state.cache.delete(key); }
  };
  const props = {
    getProperty(key) { checkLock(); return state.props.get(key) ?? null; },
    setProperty(key, value) { checkLock(); state.props.set(key, value); return this; },
    deleteProperty(key) { checkLock(); state.props.delete(key); return this; }
  };
  class TestDate extends Date { static now() { return state.now; } }
  const sandbox = {
    Date: TestDate, N: {U: 'Users'}, requestRows_: null,
    Utilities: {
      getUuid: () => crypto.randomUUID(), DigestAlgorithm: {SHA_256: 'sha256'}, Charset: {UTF_8: 'utf8'},
      computeDigest: (algorithm, value) => Array.from(crypto.createHash(algorithm).update(value, 'utf8').digest(), b => b > 127 ? b - 256 : b)
    },
    LockService: {getScriptLock: () => lock}, CacheService: {getScriptCache: () => cache},
    PropertiesService: {getScriptProperties: () => props},
    SpreadsheetApp: {flush: () => { checkLock(); state.flushes++; }},
    PayrollKdf: {
      enc: {Hex: {parse: hex => Buffer.from(hex, 'hex')}}, algo: {SHA256: 'SHA256'},
      // Node's established PBKDF2 provides an independent reference in these
      // integration tests. Root separately verifies the bundled library in GAS.
      PBKDF2(password, salt, config) {
        assert.equal(config.iterations, 600000); assert.equal(config.keySize, 8); assert.equal(config.hasher, 'SHA256');
        state.hashCalls++;
        const encoded = crypto.pbkdf2Sync(password, salt, config.iterations, 32, 'sha256').toString('hex');
        if (state.onHash) state.onHash();
        return {toString: () => encoded};
      }
    },
    sh_: name => { assert.equal(name, 'Users'); return sheet; },
    rowsR_: name => {
      assert.equal(name, 'Users');
      return state.rows.slice(1).map((row, i) => Object.assign(Object.fromEntries(state.rows[0].map((h, j) => [h, valueOf(row[j] ?? '')])), {_row: i + 2}));
    },
    num_: value => Number.isFinite(Number(value)) ? Number(value) : 0,
    adminOnly_: session => { if (!session || session.role !== 'admin') throw Error('只有老闆後台可以操作'); },
    payloadObj_: identity => ({ok: true, user: {name: identity.name, role: identity.role, employeeId: identity.id}, salary: {netPay: 12345}}),
    out_: value => JSON.parse(JSON.stringify(value)),
    ensureTimeZone_: () => {},
    readRequest_: fn => fn(),
    ContentService: {
      MimeType: {JSON: 'application/json'},
      createTextOutput(text) { return {getContent: () => text, setMimeType() { return this; }}; }
    }
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(source, context, {filename: 'AuthSecurity.gs'});
  context.payload_ = (identity, month) => context.out_(context.payloadObj_(identity, month));
  context.salary_ = (name, month) => ({name, month, netPay: 12345});
  context.autoScheduleApi = token => {
    try { const identity = context.sess_(token); context.adminOnly_(identity); return {ok: true}; }
    catch (error) { return {ok: false, message: error.message}; }
  };
  let integrationLoaded = false;
  return {
    context, state, sheet,
    login(name = adminName, pin = originalAdminPassword, lightweight = true) { return context.login_({name, pin, lightweight}); },
    admin() { return context.sess_(this.login().token); },
    staff() { return this.login(staffName, originalStaffPassword); },
    change(session, values = {}) {
      return context.saveEmployee_(session, Object.assign({row: 3, name: staffName, pin: '', role: 'staff', salaryType: '時薪', hourly: 196, monthly: 0, employeeId: 'TEST-S'}, values));
    },
    advance(ms) { state.now += ms; },
    version(row = 3) { return state.rows[row - 1][state.rows[0].indexOf('登入版本')]; },
    dispatch(body) {
      if (!integrationLoaded) {
        const integration = fs.readFileSync(path.join(__dirname, '../backend/AuthIntegration.gs'), 'utf8');
        vm.runInContext(integration, context, {filename: 'AuthIntegration.gs'});
        integrationLoaded = true;
      }
      return JSON.parse(context.doPost({postData: {contents: JSON.stringify(body)}}).getContent());
    }
  };
}

function code(fn, expected) {
  assert.throws(fn, error => error && error.code === expected);
}
function test(name, fn) {
  fn(); passed++; console.log('PASS ' + name);
}

test('existing valid short PIN migrates and remains usable without a reset', () => {
  const f = fixture(); const login = f.staff();
  assert.match(f.state.rows[2][1], /^pbkdf2_sha256\$600000\$[0-9a-f]{64}\$[0-9a-f]{64}$/);
  assert.ok(f.version()); assert.equal(f.context.sess_(login.token).name, staffName);
  const writes = f.state.writes; const version = f.version();
  const second = f.staff(); assert.notEqual(second.token, login.token);
  assert.equal(f.state.writes, writes); assert.equal(f.version(), version);
});

test('lightweight and full login responses omit password/verifier/session metadata', () => {
  const f = fixture(); const light = f.login(); const full = f.login(adminName, originalAdminPassword, false);
  for (const result of [light, full]) {
    const text = JSON.stringify(result);
    assert.equal(text.includes(originalAdminPassword), false);
    assert.equal(text.includes('pbkdf2_sha256'), false);
    assert.equal(text.includes('authVersion'), false); assert.equal(text.includes('credentialTag'), false);
  }
  for (const entry of f.state.cache.values()) {
    assert.equal(entry.value.includes(originalAdminPassword), false);
    assert.equal(entry.value.includes('pbkdf2_sha256'), false);
  }
});

test('new employee passwords are stored using the configured KDF', () => {
  const f = fixture(); const admin = f.admin();
  const result = f.change(admin, {row: 0, name: '測試新同事', pin: 'NewEmployee44!', employeeId: 'TEST-N'});
  assert.equal(result.passwordChanged, true); assert.equal(result.reauthRequired, false);
  assert.match(f.state.rows[3][1], /^pbkdf2_sha256\$600000\$/);
  const login = f.login('測試新同事', 'NewEmployee44!');
  assert.equal(f.context.sess_(login.token).id, 'TEST-N');
});

test('Unicode and long passwords are not truncated', () => {
  const f = fixture(); const admin = f.admin(); const password = '測試長密碼'.repeat(20);
  f.change(admin, {pin: password});
  const login = f.login(staffName, password); assert.equal(f.context.sess_(login.token).name, staffName);
  code(() => f.login(staffName, password.slice(0, -1)), 'AUTH_INVALID');
});

test('resetting a password retires every previously issued session for that account', () => {
  const f = fixture(); const first = f.staff(); const second = f.staff(); const admin = f.admin();
  const oldVersion = f.version(); const result = f.change(admin, {pin: 'ChangedTest43!'});
  assert.equal(result.passwordChanged, true); assert.equal(result.reauthRequired, false);
  assert.notEqual(f.version(), oldVersion);
  code(() => f.context.sess_(first.token), 'SESSION_REVOKED');
  code(() => f.context.sess_(second.token), 'SESSION_REVOKED');
  code(() => f.staff(), 'AUTH_INVALID');
  assert.equal(f.context.sess_(f.login(staffName, 'ChangedTest43!').token).name, staffName);
});

test('an administrator changing their own password receives a re-login instruction', () => {
  const f = fixture(); const login = f.login(); const admin = f.context.sess_(login.token);
  const result = f.change(admin, {row: 2, name: adminName, pin: 'ChangedAdmin45!', role: 'admin', employeeId: 'TEST-A'});
  assert.equal(result.reauthRequired, true);
  code(() => f.context.sess_(login.token), 'SESSION_REVOKED');
  assert.equal(f.context.sess_(f.login(adminName, 'ChangedAdmin45!').token).role, 'admin');
});

test('salary-only edits and legacy empty-PIN sentinels retain credential and session', () => {
  const f = fixture(); const staff = f.staff(); const admin = f.admin();
  const previous = f.state.rows[2].slice(); const revision = f.version(); const hashes = f.state.hashCalls;
  for (const pin of ['', null, undefined, 'undefined', 'null']) {
    const result = f.change(admin, {pin, hourly: 210});
    assert.equal(result.passwordChanged, false); assert.equal(result.reauthRequired, false);
    assert.equal(f.state.rows[2][1], previous[1]); assert.equal(f.version(), revision);
    assert.equal(f.context.sess_(staff.token).name, staffName);
    assert.deepEqual(f.state.rows[2].slice(6, 12), previous.slice(6, 12));
  }
  assert.equal(f.state.hashCalls, hashes);
});

test('migration and salary edits preserve unrelated columns and formulas', () => {
  const f = fixture({extraFormula: true}); f.staff(); const admin = f.admin();
  assert.equal(f.state.rows[0][13], '既有公式'); assert.equal(f.state.rows[0][14], '登入版本');
  assert.equal(f.state.rows[2][13].formula, '=2+2'); f.change(admin, {hourly: 211});
  assert.equal(f.state.rows[2][13].formula, '=2+2'); assert.equal(f.state.rows[2][13].value, 4);
});

test('a full-width sheet can receive a new auth-version column', () => {
  const f = fixture({maxColumns: 13}); f.staff();
  assert.equal(f.state.maxColumns, 14); assert.equal(f.state.rows[0][13], '登入版本');
});

test('logout is idempotent and clears only the selected server session', () => {
  const f = fixture(); const first = f.staff(); const second = f.staff();
  assert.equal(f.context.logout_({token: first.token}).ok, true);
  assert.equal(f.context.logout_({token: first.token}).ok, true);
  assert.equal(f.context.logout_({}).ok, true);
  code(() => f.context.sess_(first.token), 'SESSION_EXPIRED');
  assert.equal(f.context.sess_(second.token).name, staffName);
});

test('disable then re-enable requires a fresh login and does not restore old sessions', () => {
  const f = fixture(); const staff = f.staff(); const admin = f.admin();
  assert.equal(f.context.toggleEmployee_(admin, {row: 3}).status, '停用');
  code(() => f.staff(), 'AUTH_INVALID');
  assert.equal(f.context.toggleEmployee_(admin, {row: 3}).status, '在職');
  code(() => f.context.sess_(staff.token), 'SESSION_REVOKED');
  assert.equal(f.context.sess_(f.staff().token).name, staffName);
});

test('idle sessions expire after six hours', () => {
  const f = fixture(); const staff = f.staff(); f.advance(21600 * 1000 + 1);
  code(() => f.context.sess_(staff.token), 'SESSION_EXPIRED');
});

test('active session renewal cannot extend the twelve-hour absolute lifetime', () => {
  const f = fixture(); const staff = f.staff();
  f.advance(5 * 3600000); f.context.sess_(staff.token);
  f.advance(5 * 3600000); f.context.sess_(staff.token);
  f.advance(2 * 3600000 + 1); code(() => f.context.sess_(staff.token), 'SESSION_EXPIRED');
});

test('identity and role changes require a fresh session', () => {
  const f = fixture(); const staff = f.staff(); const admin = f.admin();
  f.change(admin, {name: '測試新姓名', role: 'admin', employeeId: 'TEST-S2'});
  code(() => f.context.sess_(staff.token), 'SESSION_REVOKED');
  const current = f.context.sess_(f.login('測試新姓名', originalStaffPassword).token);
  assert.equal(current.role, 'admin'); assert.equal(current.id, 'TEST-S2');
});

test('last active administrator cannot be disabled or demoted', () => {
  const f = fixture(); const admin = f.admin(); const before = f.state.writes;
  assert.throws(() => f.context.toggleEmployee_(admin, {row: 2}), /至少須保留一位在職管理員/);
  assert.throws(() => f.change(admin, {row: 2, name: adminName, role: 'staff', employeeId: 'TEST-A'}), /至少須保留一位在職管理員/);
  assert.equal(f.state.writes, before);
});

test('five failed logins temporarily pause that account and then recover', () => {
  const f = fixture();
  for (let n = 0; n < 4; n++) code(() => f.login(staffName, 'IncorrectSyntheticPassword'), 'AUTH_INVALID');
  code(() => f.login(staffName, 'IncorrectSyntheticPassword'), 'LOGIN_THROTTLED');
  code(() => f.staff(), 'LOGIN_THROTTLED');
  assert.equal(f.state.props.size, 1);
  f.advance(15 * 60000 + 1); const login = f.staff(); assert.equal(f.context.sess_(login.token).name, staffName);
  assert.equal(f.state.props.size, 0);
});

test('unknown account failures share one bounded persistence record', () => {
  const f = fixture();
  for (let n = 0; n < 4; n++) code(() => f.login('不存在測試帳號' + n, 'SyntheticPassword'), 'AUTH_INVALID');
  assert.deepEqual(Array.from(f.state.props.keys()), ['payroll.auth.fail.unknown']);
});

test('the failure window expires and a correct login clears recent failures', () => {
  const f = fixture(); code(() => f.login(staffName, 'WrongSyntheticPassword'), 'AUTH_INVALID');
  f.advance(15 * 60000 + 1);
  for (let n = 0; n < 4; n++) code(() => f.login(staffName, 'WrongSyntheticPassword'), 'AUTH_INVALID');
  f.staff(); assert.equal(f.state.props.size, 0);
});

test('new-password validation runs before any credential write', () => {
  const f = fixture(); const admin = f.admin(); const before = f.state.writes;
  for (const password of ['1234567', 'x'.repeat(257)]) {
    assert.throws(() => f.change(admin, {pin: password}), /8～256/);
  }
  assert.equal(f.state.writes, before);
});

test('failed persistence does not report a successful reset or change the stored credential', () => {
  const f = fixture(); const staff = f.staff(); const admin = f.admin(); const previous = f.state.rows[2][1]; const version = f.version();
  f.state.failWrite = true;
  assert.throws(() => f.change(admin, {pin: 'WriteFailureTest47!'}), /SIMULATED_WRITE_FAILURE/);
  f.state.failWrite = false;
  assert.equal(f.state.rows[2][1], previous); assert.equal(f.version(), version);
  assert.equal(f.context.sess_(staff.token).name, staffName);
});

test('manual owner password changes are noticed by the next authenticated request', () => {
  const f = fixture(); const staff = f.staff();
  f.state.rows[2][1] = 'OwnerChangedTest46!';
  code(() => f.context.sess_(staff.token), 'SESSION_REVOKED');
  const current = f.login(staffName, 'OwnerChangedTest46!'); assert.equal(f.context.sess_(current.token).name, staffName);
});

test('pre-update sessions require a fresh login under the new storage schema', () => {
  const f = fixture(); const token = crypto.randomUUID();
  f.state.cache.set('s:' + token, {value: JSON.stringify({name: staffName, id: 'TEST-S', role: 'staff'}), until: f.state.now + 100000});
  code(() => f.context.sess_(token), 'SESSION_REVOKED'); assert.equal(f.state.cache.has('s:' + token), false);
});

test('an already-held outer lock is preserved and a busy lock returns a stable error', () => {
  const f = fixture(); f.state.held = true;
  assert.equal(f.context.logout_({}).ok, true); assert.equal(f.state.held, true);
  f.state.held = false; f.state.unavailable = true;
  code(() => f.context.logout_({}), 'AUTH_BUSY'); assert.equal(f.state.held, false);
});

test('authentication errors have exact message-to-code mappings for legacy dispatchers', () => {
  const f = fixture();
  for (const expected of ['AUTH_REQUIRED', 'SESSION_EXPIRED', 'SESSION_REVOKED', 'AUTH_INVALID', 'LOGIN_THROTTLED', 'AUTH_BUSY']) {
    const error = f.context.authError_(expected); assert.equal(f.context.authErrorCode_(error.message), expected);
  }
  assert.equal(f.context.authErrorCode_('帳號權限已變更，請重新登入'), 'SESSION_REVOKED');
  assert.equal(f.context.authErrorCode_('一般網路錯誤'), '');
});

test('a manual spreadsheet change during a migrated-password verification cancels session creation', () => {
  const f = fixture(); f.staff(); const sessions = f.state.cache.size;
  f.state.onHash = () => { f.state.rows[2][1] = 'ConcurrentOwnerEdit48!'; f.state.onHash = null; };
  code(() => f.staff(), 'AUTH_BUSY'); assert.equal(f.state.cache.size, sessions);
});

test('a manual revision change during KDF verification is noticed before issuing a session', () => {
  const f = fixture(); f.staff(); const sessions = f.state.cache.size;
  f.state.onHash = () => { f.state.rows[2][f.state.rows[0].indexOf('登入版本')] = crypto.randomUUID(); f.state.onHash = null; };
  code(() => f.staff(), 'AUTH_BUSY'); assert.equal(f.state.cache.size, sessions);
});

test('the public dispatcher serializes normal login, authorized salary read and logout', () => {
  const f = fixture(); const login = f.dispatch({mode: 'login', name: staffName, pin: originalStaffPassword, lightweight: true});
  assert.equal(login.ok, true);
  const salary = f.dispatch({mode: 'salary', token: login.token, month: '2026-12'});
  assert.equal(salary.ok, true); assert.equal(salary.salary.name, staffName);
  assert.equal(f.dispatch({mode: 'logout', token: login.token}).ok, true);
  assert.equal(f.dispatch({mode: 'logout', token: login.token}).ok, true);
  const afterLogout = f.dispatch({mode: 'salary', token: login.token, month: '2026-12'});
  assert.equal(afterLogout.ok, false); assert.equal(afterLogout.code, 'SESSION_EXPIRED');
  assert.equal('salary' in afterLogout, false);
});

test('dispatcher password resets retire existing sessions and preserve success metadata', () => {
  const f = fixture(); const staff = f.dispatch({mode: 'login', name: staffName, pin: originalStaffPassword, lightweight: true});
  const admin = f.dispatch({mode: 'login', name: adminName, pin: originalAdminPassword, lightweight: true});
  const reset = f.dispatch({mode: 'saveEmployee', token: admin.token, row: 3, name: staffName, pin: 'DispatcherReset49!', role: 'staff', salaryType: '時薪', hourly: 196, employeeId: 'TEST-S'});
  assert.equal(reset.ok, true); assert.equal(reset.passwordChanged, true); assert.equal(reset.reauthRequired, false);
  const oldSession = f.dispatch({mode: 'refresh', token: staff.token});
  assert.equal(oldSession.ok, false); assert.equal(oldSession.code, 'SESSION_REVOKED');
  const next = f.dispatch({mode: 'login', name: staffName, pin: 'DispatcherReset49!', lightweight: true}); assert.equal(next.ok, true);
});

test('dispatcher errors retain only the stable intended authentication code', () => {
  const f = fixture();
  assert.equal(f.dispatch({mode: 'login', name: staffName, pin: 'IncorrectSyntheticPassword'}).code, 'AUTH_INVALID');
  assert.equal(f.dispatch({mode: 'salary'}).code, 'AUTH_REQUIRED');
  assert.equal(f.dispatch({mode: 'autoSchedule', action: 'load'}).code, 'AUTH_REQUIRED');
  const badJson = JSON.parse(f.context.doPost({postData: {contents: 'not-json'}}).getContent());
  assert.equal(badJson.ok, false); assert.equal('code' in badJson, false);
});

console.log(JSON.stringify({passed, failed: 0, data: 'synthetic only', network: false, kdf: 'Node PBKDF2-HMAC-SHA256 600000 reference'}));
