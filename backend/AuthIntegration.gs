/** Exact dispatcher replacements for the existing payroll Apps Script project. */
function legacyDoPost_(e) {
  try {
    ensureTimeZone_();
    const p = JSON.parse(e.postData.contents || "{}"), m = p.mode;
    if (m === "publicConfig") return out_({ok:true, users:users_().filter(x => x.status === "在職").map(x => x.name)});
    if (m === "login") return login_(p);
    if (m === "logout") return logout_(p);
    const s = sess_(p.token);
    const actions = {
      refresh:()=>payload_(s,p.month), offRequest:()=>off_(s,p), oil:()=>oil_(s,p),
      salary:()=>out_({ok:true,salary:salary_(s.name,p.month)}), downloadPayslip:()=>payslip_(s,p),
      requestSubstitute:()=>requestSubstitute_(s,p), respondSubstitute:()=>respondSubstitute_(s,p),
      cancelSubstitute:()=>cancelSubstitute_(s,p), reviewSubstitute:()=>reviewSubstitute_(s,p),
      adminDashboard:()=>admin_(s,p), reviewOff:()=>review_(s,p),
      checkScheduleConflict:()=>conflict_(s,p), saveShift:()=>saveShift_(s,p), deleteShift:()=>deleteShift_(s,p),
      saveEmployee:()=>saveEmployee_(s,p), toggleEmployee:()=>toggleEmployee_(s,p),
      saveSettings:()=>saveSettings_(s,p), saveStaffNotice:()=>saveStaffNotice_(s,p),
      publishSchedule:()=>publishSchedule_(s,p), exportPayroll:()=>export_(s,p)
    };
    if (!Object.prototype.hasOwnProperty.call(actions,m)) throw Error("不支援的操作");
    return actions[m]();
  } catch (error) {
    return out_({ok:false,message:error.message || "系統錯誤",code:error.code || ""});
  }
}

function doPost(e) {
  try {
    const p=JSON.parse(e.postData.contents || "{}");
    if (p.mode === "autoSchedule") return out_(autoScheduleApi(p.token,p.action,p.input));
    const mutations=["login","logout","offRequest","oil","requestSubstitute","respondSubstitute","cancelSubstitute","reviewSubstitute","reviewOff","saveShift","deleteShift","saveEmployee","toggleEmployee","saveSettings","saveStaffNotice","publishSchedule"];
    if (!mutations.includes(p.mode)) return readRequest_(()=>legacyDoPost_(e));
    const lock=LockService.getScriptLock();
    if (!lock.tryLock(30000)) throw authError_("AUTH_BUSY");
    try { return legacyDoPost_(e); }
    finally { lock.releaseLock(); }
  } catch (error) {
    return out_({ok:false,message:error.message || "系統錯誤",code:error.code || ""});
  }
}

function out_(value) {
  if (value && value.ok === false) {
    const code=value.code || authErrorCode_(String(value.message || ""));
    if (code) value.code=code;
    else if (Object.prototype.hasOwnProperty.call(value,"code")) delete value.code;
  }
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
