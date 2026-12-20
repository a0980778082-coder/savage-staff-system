/**
 * Payroll authentication update. Integrate the five existing-name functions by
 * replacement, not by appending duplicate declarations to the live source.
 * PasswordKdf.gs supplies the unchanged CryptoJS 4.2.0 implementation.
 * No production credentials, employee records, or password values belong here.
 */
const PAYROLL_AUTH_ = Object.freeze({
  schema: 2,
  iterations: 600000,
  idleSeconds: 21600,
  absoluteMs: 12 * 60 * 60 * 1000,
  failureWindowMs: 15 * 60 * 1000,
  failureLimit: 5,
  versionHeader: "登入版本",
  failurePrefix: "payroll.auth.fail."
});

function login_(p) {
  return authWithLock_(function () {
    authClearUserReadCache_();
    p = p || {};
    const name = typeof p.name === "string" ? p.name.trim() : "";
    const inputIsText = typeof p.pin === "string" || typeof p.pin === "number";
    const pin = inputIsText ? String(p.pin) : "";
    const matches = users_().filter(function (u) { return u.name === name; });
    const user = matches.length === 1 ? matches[0] : null;
    const failureKey = authFailureKey_(user);
    const now = Date.now();
    const failures = authReadFailures_(failureKey, now);
    if (failures.blockedUntil > now) throw authError_("LOGIN_THROTTLED");
    const usableInput = name.length > 0 && name.length <= 200 && pin.length > 0 && pin.length <= 4096;
    const valid = usableInput && user && user.status === "在職" &&
      authVerifyPassword_(pin, String(user.pin == null ? "" : user.pin));
    if (!valid) {
      authRecordFailure_(failureKey, failures, now);
      throw authError_(failures.blockedUntil > now ? "LOGIN_THROTTLED" : "AUTH_INVALID");
    }

    // Change storage only after the submitted existing password has matched.
    // Reading the row again after the KDF also protects against a simultaneous
    // manual spreadsheet edit, which is outside the Apps Script lock.
    const legacy = !authIsEncodedPassword_(String(user.pin));
    const encoded = legacy ? authHashPassword_(pin) : String(user.pin);
    const meta = authUserSheet_(legacy || !user.authVersion);
    const current = authReadUserRow_(meta, user.row);
    if (!authRowMatchesUser_(current.values, user, meta.versionIndex)) throw authError_("AUTH_BUSY");
    if (legacy || !user.authVersion) {
      const revision = Utilities.getUuid();
      current.writeValues[1] = encoded;
      current.writeValues[meta.versionIndex] = revision;
      authWriteUserRow_(meta, user.row, current.writeValues);
      user.pin = encoded;
      user.authVersion = revision;
    }

    const issuedAt = Date.now();
    const token = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    const session = {
      schema: PAYROLL_AUTH_.schema,
      name: user.name,
      id: user.id,
      role: user.role,
      authVersion: user.authVersion,
      credentialTag: authCredentialTag_(String(user.pin)),
      issuedAt: issuedAt,
      expiresAt: issuedAt + PAYROLL_AUTH_.absoluteMs
    };
    CacheService.getScriptCache().put("s:" + token, JSON.stringify(session), PAYROLL_AUTH_.idleSeconds);
    PropertiesService.getScriptProperties().deleteProperty(failureKey);
    const identity = {name: user.name, role: user.role, id: user.id};
    const result = p.lightweight === true
      ? {ok: true, user: {name: user.name, role: user.role, employeeId: user.id}}
      : payloadObj_(identity);
    result.token = token;
    return out_(result);
  });
}

function sess_(token) {
  return authWithLock_(function () {
    if (!authValidToken_(token)) throw authError_("AUTH_REQUIRED");
    const cache = CacheService.getScriptCache();
    const key = "s:" + token;
    const value = cache.get(key);
    if (!value) throw authError_("SESSION_EXPIRED");
    let session;
    try { session = JSON.parse(value); }
    catch (e) { cache.remove(key); throw authError_("SESSION_REVOKED"); }
    const now = Date.now();
    const validShape = session && typeof session === "object" && !Array.isArray(session) &&
      session.schema === PAYROLL_AUTH_.schema && typeof session.name === "string" &&
      typeof session.id === "string" && typeof session.role === "string" &&
      typeof session.authVersion === "string" && session.authVersion.length > 0 &&
      typeof session.credentialTag === "string" && /^[0-9a-f]{64}$/.test(session.credentialTag) &&
      Number.isFinite(session.issuedAt) && Number.isFinite(session.expiresAt) &&
      session.expiresAt > session.issuedAt && session.issuedAt <= now + 5000 &&
      session.expiresAt - session.issuedAt <= PAYROLL_AUTH_.absoluteMs;
    if (!validShape) { cache.remove(key); throw authError_("SESSION_REVOKED"); }
    if (now >= session.expiresAt) { cache.remove(key); throw authError_("SESSION_EXPIRED"); }
    authClearUserReadCache_();
    const matches = users_().filter(function (u) {
      return u.name === session.name && String(u.id || "") === session.id;
    });
    const user = matches.length === 1 ? matches[0] : null;
    if (!user || user.status !== "在職" || user.role !== session.role ||
        !authEqual_(user.authVersion, session.authVersion) ||
        !authEqual_(authCredentialTag_(String(user.pin)), session.credentialTag)) {
      cache.remove(key);
      throw authError_("SESSION_REVOKED");
    }
    const remainingSeconds = Math.max(1, Math.ceil((session.expiresAt - now) / 1000));
    cache.put(key, value, Math.min(PAYROLL_AUTH_.idleSeconds, remainingSeconds));
    // authVersion is internal request context; existing API projections must
    // continue selecting only public identity fields explicitly.
    return {name: user.name, role: user.role, id: user.id, authVersion: user.authVersion};
  });
}

function users_() {
  return rowsR_(N.U).filter(function (r) { return r["姓名"]; }).map(function (r) {
    return {
      row: r._row, name: String(r["姓名"]).trim(), pin: r["密碼"],
      role: String(r["角色"] || "staff"), salaryType: String(r["薪資類型"] || "時薪"),
      monthly: num_(r["月薪"]), hourly: num_(r["時薪"]),
      b1: num_(r["責任獎金"]), b2: num_(r["全勤獎金"]), b3: num_(r["技術獎金"]),
      labor: num_(r["勞保"]), health: num_(r["健保"]),
      status: String(r["在職狀態"] || ""), id: String(r["員工編號"] || ""),
      authVersion: String(r[PAYROLL_AUTH_.versionHeader] || "")
    };
  });
}

function saveEmployee_(s, p) {
  return authWithLock_(function () {
    authRequireCurrentAdmin_(s);
    p = p || {};
    const row = Number(p.row || 0);
    const name = String(p.name || "").trim();
    const submittedPin = String(p.pin == null ? "" : p.pin).trim();
    const pin = submittedPin === "undefined" || submittedPin === "null" ? "" : submittedPin;
    if (!Number.isSafeInteger(row) || row < 0 || row === 1) throw Error("資料列錯誤");
    if (!name || (!row && !pin)) throw Error("姓名與新員工登入密碼必填");
    if (name.length > 200) throw Error("員工姓名過長");
    const role = String(p.role || "staff");
    if (role !== "admin" && role !== "staff") throw Error("員工角色設定錯誤");
    if (pin) authValidateNewPassword_(pin);
    const allUsers = users_();
    if (allUsers.some(function (u) { return u.row !== row && u.name === name; })) throw Error("員工姓名已存在");
    const previous = row ? allUsers.find(function (u) { return u.row === row; }) : null;
    if (row && !previous) throw Error("找不到員工資料");
    if (previous && previous.role === "admin" && previous.status === "在職" && role !== "admin") {
      authRequireAnotherAdmin_(allUsers, row);
    }
    const employeeId = String(p.employeeId || "").trim();
    const identityChanged = !!previous &&
      (previous.name !== name || previous.role !== role || previous.id !== employeeId);
    const credentialChanged = !!pin || identityChanged;
    const encoded = pin ? authHashPassword_(pin) : null;
    const meta = authUserSheet_(true);
    const rowNumber = row || meta.sheet.getLastRow() + 1;
    let values;
    if (previous) {
      const current = authReadUserRow_(meta, row);
      if (!authRowMatchesUser_(current.values, previous, meta.versionIndex)) throw authError_("AUTH_BUSY");
      values = current.writeValues;
    } else {
      values = new Array(meta.width).fill("");
      for (let i = 6; i <= 10; i++) values[i] = 0;
      values[11] = "在職";
    }
    values[0] = name;
    if (encoded !== null) values[1] = encoded;
    values[2] = role;
    values[3] = String(p.salaryType || "時薪");
    values[4] = num_(p.monthly);
    values[5] = num_(p.hourly);
    values[12] = employeeId;
    if (!previous || credentialChanged || !previous.authVersion) values[meta.versionIndex] = Utilities.getUuid();
    authWriteUserRow_(meta, rowNumber, values);
    if (pin) PropertiesService.getScriptProperties().deleteProperty(PAYROLL_AUTH_.failurePrefix + rowNumber);
    const sameAccount = previous && previous.name === s.name && String(previous.id || "") === String(s.id || "");
    return out_({ok: true, passwordChanged: !!pin, reauthRequired: !!(sameAccount && credentialChanged)});
  });
}

function toggleEmployee_(s, p) {
  return authWithLock_(function () {
    authRequireCurrentAdmin_(s);
    const row = Number(p && p.row);
    if (!Number.isSafeInteger(row) || row < 2) throw Error("資料列錯誤");
    const allUsers = users_();
    const user = allUsers.find(function (u) { return u.row === row; });
    if (!user) throw Error("找不到員工資料");
    const next = user.status === "在職" ? "停用" : "在職";
    if (user.role === "admin" && next === "停用") authRequireAnotherAdmin_(allUsers, row);
    const meta = authUserSheet_(true);
    const current = authReadUserRow_(meta, row);
    if (!authRowMatchesUser_(current.values, user, meta.versionIndex)) throw authError_("AUTH_BUSY");
    current.writeValues[11] = next;
    current.writeValues[meta.versionIndex] = Utilities.getUuid();
    authWriteUserRow_(meta, row, current.writeValues);
    PropertiesService.getScriptProperties().deleteProperty(PAYROLL_AUTH_.failurePrefix + row);
    const sameAccount = user.name === s.name && String(user.id || "") === String(s.id || "");
    return out_({ok: true, status: next, reauthRequired: !!sameAccount});
  });
}

function logout_(p) {
  return authWithLock_(function () {
    // Logout is idempotent, including an already expired session. It is routed
    // before sess_ so an expired token does not prevent a successful sign-out.
    const token = p && p.token;
    if (authValidToken_(token)) CacheService.getScriptCache().remove("s:" + token);
    return out_({ok: true});
  });
}

function authWithLock_(fn) {
  const lock = LockService.getScriptLock();
  const ownsLock = !lock.hasLock();
  if (ownsLock && !lock.tryLock(10000)) throw authError_("AUTH_BUSY");
  try { return fn(); }
  finally { if (ownsLock) lock.releaseLock(); }
}

function authValidToken_(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{20,128}$/.test(token);
}

function authValidateNewPassword_(password) {
  const length = Array.from(password).length;
  if (length < 8 || length > 256) throw Error("新登入密碼請設定為 8～256 個字");
}

function authHashPassword_(password) {
  const salt = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(salt)) throw Error("無法建立登入保護，請稍後再試");
  const derived = PayrollKdf.PBKDF2(password, PayrollKdf.enc.Hex.parse(salt), {
    keySize: 8,
    iterations: PAYROLL_AUTH_.iterations,
    hasher: PayrollKdf.algo.SHA256
  }).toString(PayrollKdf.enc.Hex);
  if (!/^[0-9a-f]{64}$/.test(derived)) throw Error("無法建立登入保護，請稍後再試");
  return "pbkdf2_sha256$" + PAYROLL_AUTH_.iterations + "$" + salt + "$" + derived;
}

function authIsEncodedPassword_(stored) {
  return /^pbkdf2_sha256\$600000\$[0-9a-f]{64}\$[0-9a-f]{64}$/.test(stored);
}

function authVerifyPassword_(password, stored) {
  if (stored.indexOf("pbkdf2_sha256$") === 0) {
    if (!authIsEncodedPassword_(stored)) return false;
    const fields = stored.split("$");
    const derived = PayrollKdf.PBKDF2(password, PayrollKdf.enc.Hex.parse(fields[2]), {
      keySize: 8,
      iterations: PAYROLL_AUTH_.iterations,
      hasher: PayrollKdf.algo.SHA256
    }).toString(PayrollKdf.enc.Hex);
    return authEqual_(derived, fields[3]);
  }
  return stored.length > 0 && authEqual_(password, stored);
}

function authCredentialTag_(stored) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, stored, Utilities.Charset.UTF_8)
    .map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, "0"); }).join("");
}

function authEqual_(a, b) {
  a = String(a == null ? "" : a);
  b = String(b == null ? "" : b);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return difference === 0;
}

function authClearUserReadCache_() {
  if (typeof requestRows_ !== "undefined" && requestRows_) delete requestRows_[N.U];
}

function authUserSheet_(ensureVersion) {
  const sheet = sh_(N.U);
  let width = Math.max(13, sheet.getLastColumn());
  const headers = sheet.getRange(1, 1, 1, width).getValues()[0].map(String);
  const required = ["姓名", "密碼", "角色", "薪資類型", "月薪", "時薪", "責任獎金", "全勤獎金", "技術獎金", "勞保", "健保", "在職狀態", "員工編號"];
  if (required.some(function (name, i) { return headers[i] !== name; })) throw Error("員工欄位設定錯誤，請聯絡管理員");
  if (headers.filter(function (name) { return name === PAYROLL_AUTH_.versionHeader; }).length > 1) {
    throw Error("登入版本欄位重複，請聯絡管理員");
  }
  let versionIndex = headers.indexOf(PAYROLL_AUTH_.versionHeader);
  if (versionIndex < 0 && ensureVersion) {
    if (width >= sheet.getMaxColumns()) sheet.insertColumnAfter(width);
    versionIndex = width;
    width += 1;
    sheet.getRange(1, versionIndex + 1).setValue(PAYROLL_AUTH_.versionHeader);
    authClearUserReadCache_();
  }
  return {sheet: sheet, width: width, versionIndex: versionIndex};
}

function authReadUserRow_(meta, row) {
  if (!Number.isSafeInteger(row) || row < 2 || row > meta.sheet.getLastRow()) throw Error("找不到員工資料");
  const range = meta.sheet.getRange(row, 1, 1, meta.width);
  const values = range.getValues()[0];
  const formulas = range.getFormulas()[0];
  // setValues can keep formulas intact by writing their existing formula text.
  const writeValues = values.map(function (value, i) { return formulas[i] || value; });
  return {values: values, writeValues: writeValues};
}

function authWriteUserRow_(meta, row, values) {
  if (meta.versionIndex < 0 || values.length !== meta.width) throw Error("登入欄位設定錯誤");
  meta.sheet.getRange(row, 2).setNumberFormat("@");
  meta.sheet.getRange(row, meta.versionIndex + 1).setNumberFormat("@");
  meta.sheet.getRange(row, 1, 1, meta.width).setValues([values]);
  SpreadsheetApp.flush();
  authClearUserReadCache_();
}

function authRowMatchesUser_(row, user, versionIndex) {
  return String(row[0] || "").trim() === user.name &&
    String(row[1] == null ? "" : row[1]) === String(user.pin == null ? "" : user.pin) &&
    String(row[2] || "staff") === user.role &&
    String(row[11] || "") === user.status && String(row[12] || "") === String(user.id || "") &&
    String(versionIndex < 0 ? "" : row[versionIndex] || "") === String(user.authVersion || "");
}

function authRequireCurrentAdmin_(session) {
  adminOnly_(session);
  authClearUserReadCache_();
  const matches = users_().filter(function (u) {
    return u.name === session.name && String(u.id || "") === String(session.id || "");
  });
  const actor = matches.length === 1 ? matches[0] : null;
  if (!actor || actor.status !== "在職" || actor.role !== "admin" ||
      (session.authVersion && session.authVersion !== actor.authVersion)) {
    throw authError_("SESSION_REVOKED");
  }
}

function authRequireAnotherAdmin_(users, row) {
  if (!users.some(function (u) { return u.row !== row && u.role === "admin" && u.status === "在職"; })) {
    throw Error("至少須保留一位在職管理員");
  }
}

function authFailureKey_(user) {
  return PAYROLL_AUTH_.failurePrefix + (user ? user.row : "unknown");
}

function authReadFailures_(key, now) {
  const raw = PropertiesService.getScriptProperties().getProperty(key);
  let state;
  try { state = raw ? JSON.parse(raw) : null; } catch (e) { state = null; }
  if (state && Number.isFinite(state.blockedUntil) && state.blockedUntil > now &&
      Number.isInteger(state.count) && state.count >= PAYROLL_AUTH_.failureLimit) return state;
  if (!state || !Number.isInteger(state.count) || state.count < 0 ||
      !Number.isFinite(state.windowStart) || now >= state.windowStart + PAYROLL_AUTH_.failureWindowMs ||
      state.windowStart > now || (state.blockedUntil && state.blockedUntil <= now)) {
    return {count: 0, windowStart: now, blockedUntil: 0};
  }
  return {count: state.count, windowStart: state.windowStart, blockedUntil: 0};
}

function authRecordFailure_(key, state, now) {
  state.count += 1;
  if (state.count >= PAYROLL_AUTH_.failureLimit) state.blockedUntil = now + PAYROLL_AUTH_.failureWindowMs;
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(state));
}

function authError_(code) {
  const messages = {
    AUTH_REQUIRED: "請先登入",
    SESSION_EXPIRED: "登入已逾時",
    SESSION_REVOKED: "登入狀態已失效，請重新登入",
    AUTH_INVALID: "姓名或密碼不正確",
    LOGIN_THROTTLED: "登入錯誤次數過多，請 15 分鐘後再試",
    AUTH_BUSY: "登入服務忙碌，請稍後再試"
  };
  const error = new Error(messages[code] || "登入未完成");
  error.code = code;
  return error;
}

function authErrorCode_(message) {
  const codes = {
    "請先登入": "AUTH_REQUIRED",
    "登入已逾時": "SESSION_EXPIRED",
    "登入狀態已失效，請重新登入": "SESSION_REVOKED",
    "帳號權限已變更，請重新登入": "SESSION_REVOKED",
    "姓名或密碼不正確": "AUTH_INVALID",
    "登入錯誤次數過多，請 15 分鐘後再試": "LOGIN_THROTTLED",
    "登入服務忙碌，請稍後再試": "AUTH_BUSY"
  };
  return Object.prototype.hasOwnProperty.call(codes, message) ? codes[message] : "";
}
