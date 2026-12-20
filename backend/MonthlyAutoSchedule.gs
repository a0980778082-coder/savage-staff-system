/**
 * 每月自動排班：每月 25 日 09:00（Asia/Taipei）自動產生「下個月」排班草稿，
 * 使用既有 asRules_ / asSnapshot_（含排休申請）/ asBuild_ 規則，不改變資料邏輯。
 * 草稿產生後以 OneSignal 推播 + Email 通知老闆（admin），
 * 老闆在網站後台按「一鍵核准並公布」即可。
 * 若該月已有草稿（含已確認），不覆蓋，避免洗掉老闆手動調整。
 * 首次部署需在 Apps Script 執行一次 installMonthlyAutoScheduleTrigger()。
 */
function installMonthlyAutoScheduleTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'monthlyAutoSchedule') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('monthlyAutoSchedule')
    .timeBased()
    .onMonthDay(25)
    .atHour(9)
    .nearMinute(0)
    .inTimezone('Asia/Taipei')

    .create();
  installMonthlyLeaveReminderTrigger();  return '已建立每月 20 日 09:00 員工提醒與 25 日 09:00 自動排班觸發條件';
}

function monthlyAutoSchedule() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return '已有排班產生作業進行中，略過';
  try {
    var nowYm = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM').split('-');
    var next = new Date(Number(nowYm[0]), Number(nowYm[1]), 1); // 下個月 1 日
    var month = next.getFullYear() + '-' + ('0' + (next.getMonth() + 1)).slice(-2);
    var existing = asReadDraft_(month);
    if (existing) {
      Logger.log(month + ' 已有草稿（狀態：' + (existing.status || 'draft') + '），不覆蓋');
      return month + ' 已有草稿，未覆蓋';
    }
    month = asMonth_(month);
    var rules = asRules_();    rules.employees = (rules.employees || []).filter(function (e) { return e.name !== '信雄'; }); // 老闆信雄不需排班
    var snapshot = asSnapshot_();
    var result = asBuild_(month, rules, snapshot, []);
    var draft = {
      month: month, id: Utilities.getUuid(),
      status: 'draft',
      assignments: result.assignments,
      gaps: result.gaps, summary: result.summary,
      createdAt: new Date().toISOString(),
      createdBy: '系統自動產生',
      fingerprint: asFingerprint_(snapshot, rules)
      
    };
    asWriteDraft_(draft);
    notifyBossAutoDraft_(month, result);
    return month + ' 排班草稿已自動產生並通知老闆';
  } catch (err) {
    Logger.log('每月自動排班失敗：' + err);
    try { notifyBossAutoDraft_(null, null, String(err)); } catch (e) {}
    throw err;
  } finally {
    lock.releaseLock();
  }
}

function notifyBossAutoDraft_(month, result, errorText) {
  var site = 'https://a0980778082-coder.github.io/savage-staff-system/';
  var title = errorText ? '⚠️ 自動排班產生失敗' : '📋 ' + month + ' 排班草稿已自動產生';
  var body = errorText
    ? '每月自動排班發生錯誤：' + errorText + '，請至後台手動產生。'
    : month + ' 班表草稿已依現有規則與排休申請自動產生，待老闆核准。請開啟老闆後台，按「一鍵核准並公布」。';
  try {
    var adminIds = users_()
      .filter(function (u) { return u.role === 'admin' && u.status !== '離職'; })
      .map(function (u) { return (u.id || u.name) ? 'staff_' + (u.id || u.name) : ''; })
      .filter(Boolean);
    if (adminIds.length && typeof sendOneSignalPush_ === 'function') {
      sendOneSignalPush_(adminIds, title, body, site);
    }
  } catch (e) { Logger.log('推播老闆失敗：' + e); }
  try {
    var email = Session.getEffectiveUser().getEmail();
    if (email) MailApp.sendEmail(email, title, body + '\n\n' + site);
  } catch (e) { Logger.log('Email 通知老闆失敗：' + e); }
}
/** 每月 20 日 09:00 提醒員工在 25 日自動排班前提交下個月排休/班表需求（排除老闆信雄），並通知老闆摘要。員工資料若有 email 欄位會一併寄信。 */
function installMonthlyLeaveReminderTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'monthlyLeaveReminder') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('monthlyLeaveReminder').timeBased().onMonthDay(20).atHour(9).nearMinute(0).inTimezone('Asia/Taipei').create();
  return '已建立每月 20 日 09:00 員工排休提醒觸發條件';
}
function monthlyLeaveReminder() {
  var site = 'https://a0980778082-coder.github.io/savage-staff-system/';
  var p = Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy-MM').split('-');
  var next = new Date(Number(p[0]), Number(p[1]), 1);
  var month = next.getFullYear() + '-' + ('0' + (next.getMonth() + 1)).slice(-2);
  var all = users_();
  var employees = all.filter(function (u) { return u.status !== '離職' && u.name !== '信雄' && u.role !== 'admin'; });
  var ids = employees.map(function (u) { return (u.id || u.name) ? 'staff_' + (u.id || u.name) : ''; }).filter(Boolean);
  var title = '⏰ 請提交 ' + month + ' 排休需求';
  var body = month + ' 班表將於本月 25 日自動產生，請在 25 日前登入系統提交排休/班表需求，逾期將依現有資料排班。';
  var pushed = 0, emailed = 0;
  try { if (ids.length && typeof sendOneSignalPush_ === 'function') { sendOneSignalPush_(ids, title, body, site); pushed = ids.length; } } catch (e) { Logger.log('推播員工提醒失敗：' + e); }
  try {
    var emails = employees.map(function (u) { return String(u.email || ''); }).filter(function (x) { return x.indexOf('@') > 0; });
    if (emails.length) { MailApp.sendEmail(emails.join(','), title, body + '\n\n' + site); emailed = emails.length; }
  } catch (e) { Logger.log('Email 員工提醒失敗：' + e); }
  var summary = month + ' 排休提醒已發送：推播 ' + pushed + ' 位員工' + (emailed ? ('、Email ' + emailed + ' 位') : '（員工資料無 email，未寄信）') + '，不含信雄。25 日將自動產生草稿待老闆核准。';
  try {
    var adminIds = all.filter(function (u) { return u.role === 'admin' && u.status !== '離職'; }).map(function (u) { return (u.id || u.name) ? 'staff_' + (u.id || u.name) : ''; }).filter(Boolean);
    if (adminIds.length && typeof sendOneSignalPush_ === 'function') sendOneSignalPush_(adminIds, '📣 已提醒員工提交排休', summary, site);
  } catch (e) { Logger.log('推播老闆摘要失敗：' + e); }
  try { var bossEmail = Session.getEffectiveUser().getEmail(); if (bossEmail) MailApp.sendEmail(bossEmail, '📣 已提醒員工提交 ' + month + ' 排休', summary + '\n\n' + site); } catch (e) { Logger.log('Email 老闆摘要失敗：' + e); }
  Logger.log(summary);
  return summary;
}
