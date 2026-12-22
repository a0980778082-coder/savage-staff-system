(()=>{
"use strict";
const safeStore={getItem(k){try{return window.localStorage.getItem(k)}catch(e){return null}},setItem(k,v){try{window.localStorage.setItem(k,v)}catch(e){}},removeItem(k){try{window.localStorage.removeItem(k)}catch(e){}}};
const $=id=>document.getElementById(id),cfg=window.SAVAGE_CONFIG;
const AUTH_TOKEN_KEY="savage_token";
let authEpoch=0,pushIdentityQueue=Promise.resolve();
let token=safeStore.getItem(AUTH_TOKEN_KEY)||"",me=null,data=null,employees=[],noticeShownKey="";
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const money=x=>"$"+Math.round(Number(x||0)).toLocaleString("zh-TW");
const taipeiDate=d=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).format(d);
const today=()=>taipeiDate(new Date()),ym=()=>today().slice(0,7);
const daysInMonth=month=>{const [y,m]=String(month).split("-").map(Number);return y&&m?new Date(y,m,0).getDate():0};
const progressKey=month=>`savage_schedule_progress_${month}`;
function nextDate(date){const [y,m,d]=String(date).split("-").map(Number);const n=new Date(Date.UTC(y,m-1,d+1));return n.toISOString().slice(0,10)}
function toast(t){if(!t)return;$("toast").textContent=t;$("toast").hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>$("toast").hidden=true,3000)}
function showStatus(type,title,message){
  const modal=$("statusModal"),spinner=$("statusSpinner"),icon=$("statusIcon");
  $("statusTitle").textContent=title;
  $("statusMessage").textContent=message||"";
  modal.hidden=false;
  if(type==="loading"){
    spinner.hidden=false;icon.hidden=true;icon.className="status-icon";
  }else{
    spinner.hidden=true;icon.hidden=false;
    icon.className="status-icon "+(type==="success"?"ok":"error");
    icon.textContent=type==="success"?"✓":"!";
  }
}
function hideStatus(delay=0){
  clearTimeout(hideStatus.t);
  hideStatus.t=setTimeout(()=>$("statusModal").hidden=true,delay);
}

async function api(mode,p={}) {
  const requestedEpoch=authEpoch,requestedToken=mode==="logout"?String(p.token||""):token;
  const guarded=mode!=="publicConfig"&&mode!=="logout";
  const isCurrent=()=>authEpoch===requestedEpoch&&token===requestedToken;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),45000);
  try {
    if(!cfg||!cfg.API_URL)throw Error("未載入後端網址，請重新整理網頁。");
    if(guarded&&mode!=="login"&&!requestedToken){
      const e=Error("請重新登入後再操作。");e.code="AUTH_REQUIRED";
      clearSession({message:e.message});e.authCleared=true;throw e;
    }
    const r=await fetch(cfg.API_URL,{method:"POST",cache:"no-store",credentials:"omit",headers:{"Content-Type":"text/plain;charset=utf-8"},body:JSON.stringify({...p,mode,token:requestedToken}),signal:controller.signal});
    if(guarded&&!isCurrent())throw sessionChangedError();
    if(!r.ok)throw Error("後端回應失敗（HTTP "+r.status+"），請稍後重試。");
    const raw=await r.text();let j;try{j=JSON.parse(raw)}catch(e){throw Error("後端未回傳系統資料，請確認 config.js 的網址及 Apps Script 網頁應用程式存取權限。");}
    if(guarded&&!isCurrent())throw sessionChangedError();
    if(!j.ok){
      const e=Error(j.message||"操作失敗");e.code=String(j.code||j.errorCode||"");
      if(mode!=="login"&&guarded&&isSessionFailure(e)){
        clearSession({message:e.message||"登入已失效，請重新登入。"});e.authCleared=true;
      }
      throw e;
    }
    return j;
  }catch(e){
    if(!e.authCleared&&guarded&&!isCurrent())throw sessionChangedError();
    if(e.name==="AbortError")throw Error("伺服器回應超過45秒，請稍後重試。這不代表密碼錯誤。");
    if(e instanceof TypeError)throw Error("無法連接員工系統，請檢查網路或後端部署網址。");
    throw e;
  }finally{clearTimeout(timer)}
}
const PUBLIC_CONFIG_CACHE_KEY="savagePublicConfigV1"; const PUBLIC_CONFIG_CACHE_TTL_MS=5*60*1000; function readCachedPublicConfig(){try{const raw=sessionStorage.getItem(PUBLIC_CONFIG_CACHE_KEY);if(!raw)return null;const c=JSON.parse(raw);if(!c||!c.data||Date.now()-c.savedAt>PUBLIC_CONFIG_CACHE_TTL_MS)return null;return c.data;}catch(e){return null;}} function writeCachedPublicConfig(p){try{sessionStorage.setItem(PUBLIC_CONFIG_CACHE_KEY,JSON.stringify({savedAt:Date.now(),data:p}));}catch(e){}} function invalidatePublicConfigCache(){try{sessionStorage.removeItem(PUBLIC_CONFIG_CACHE_KEY);}catch(e){}} function publicConfigNames(p){if(!p)return[];if(Array.isArray(p.employees))return p.employees.filter(function(x){return !x.status||x.status==="在職";}).map(function(x){return x.name;});return p.users||[];} function applyPublicConfig(p){const names=publicConfigNames(p);if(names.length)$("loginName").innerHTML=names.map(function(x){return `<option>${esc(x)}</option>`;}).join("");} async function fetchPublicConfig(){const p=await api("publicConfig");writeCachedPublicConfig(p);applyPublicConfig(p);return p;} async function getPublicConfig(opts){if(!(opts&&opts.force)){const cached=readCachedPublicConfig();if(cached){applyPublicConfig(cached);fetchPublicConfig().catch(function(){});return cached;}}return fetchPublicConfig();} function preloadPublicConfig(){getPublicConfig().catch(function(){});} function sessionChangedError(){const e=Error("");e.code="SESSION_CHANGED";return e}
function isSessionFailure(e){return ["AUTH_REQUIRED","SESSION_EXPIRED","SESSION_REVOKED"].includes(e.code)||["登入已逾時","帳號權限已變更，請重新登入"].includes(e.message)}
function handleReauthentication(result){
  if(!result||result.reauthRequired!==true)return false;
  const message=result.passwordChanged?"密碼已更新，請重新登入。":"帳號資料已更新，請重新登入。";
  clearSession({message});toast(message);return true;
}

function queuePushIdentity(action){
  window.OneSignalDeferred=window.OneSignalDeferred||[];
  window.OneSignalDeferred.push(OneSignal=>{
    pushIdentityQueue=pushIdentityQueue.then(()=>action(OneSignal)).catch(error=>console.warn("推播身分同步失敗：",error));
    return pushIdentityQueue;
  });
}
async function linkOneSignalUser(user) {
  const linkEpoch=authEpoch,linkToken=token;
  if(!user||!linkToken)return;
  try {
    const externalId = user.employeeId
      ? `staff_${user.employeeId}`
      : `staff_${user.name}`;

    queuePushIdentity(async function (OneSignal) {
      if(authEpoch!==linkEpoch||token!==linkToken)return;
      await OneSignal.login(externalId);
      if(authEpoch!==linkEpoch||token!==linkToken)return;
      await OneSignal.User.addTags({
        employee_name: user.name,
        employee_id: user.employeeId || "",
        role: user.role || "staff"
      });

      console.log("OneSignal 已綁定員工：", externalId);
    });
  } catch (error) {
    console.warn("OneSignal 員工綁定失敗：", error);
  }
}

async function unlinkOneSignalUser() {
  const unlinkEpoch=authEpoch;
  try {
    queuePushIdentity(async function (OneSignal) {
      if(authEpoch!==unlinkEpoch||token)return;
      await OneSignal.logout();
      console.log("OneSignal 員工身分已解除");
    });
  } catch (error) {
    console.warn("OneSignal 登出失敗：", error);
  }
}

function page(n) {
  document.querySelectorAll(".page").forEach(x=>
    x.classList.toggle("active",x.id==="page-"+n)
  );
  document.querySelectorAll(".tabs button").forEach(x=>
    x.classList.toggle("active",x.dataset.page===n)
  );
}

async function boot() {
  ["offDate","oilDate","shiftDate"].forEach(id=>{
    if($(id))$(id).value=today();
  });

  if($("salaryMonth"))$("salaryMonth").value=ym();
  if($("adminMonth"))$("adminMonth").value=ym();

  $("loginMsg").textContent="正在載入員工姓名…";
  const p=await getPublicConfig();
  $("loginName").innerHTML=publicConfigNames(p)
    .map(x=>`<option>${esc(x)}</option>`)
    .join("");

  $("loginMsg").textContent=publicConfigNames(p).length?"":"目前沒有可登入的在職員工，請檢查 Users 資料。";
  if(token){
    try{
      await refresh();
      await linkOneSignalUser(me);
    }catch(e){
      if(e.code!=="SESSION_CHANGED"&&!isSessionFailure(e))throw e;
    }
  }
}

async function login() {
  const name=$("loginName").value,pin=$("loginPin").value;
  $("loginMsg").textContent="";
  if(!name||!pin){showStatus("error","資料未填完整","請選擇姓名並輸入密碼。");hideStatus(1800);return}
  clearSession();
  const loginEpoch=authEpoch;
  $("loginBtn").disabled=true;
  showStatus("loading","登入中","正在確認帳號與密碼，請稍候…");
  try{
    const r=await api("login",{name,pin,lightweight:true});
    if(loginEpoch!==authEpoch)return;
    if(typeof r.token!=="string"||!r.token||!r.user)throw Error("登入回應不完整，請稍後重試。");
    token=r.token;safeStore.setItem(AUTH_TOKEN_KEY,token);me=r.user;
    $("loginPin").value="";
    data=null;showApp();hideStatus();
    void linkOneSignalUser(me);
    await loadSignedInData(); preloadPublicConfig(); if(me&&me.role==="admin") void loadAdmin();
  }catch(e){
    if(e.code==="SESSION_CHANGED")return;
    const msg=e.message||"登入失敗，請稍後再試";
    $("loginMsg").textContent=msg;
    showStatus("error","登入未完成",msg);hideStatus(2200);
  }finally{if(loginEpoch===authEpoch)$("loginBtn").disabled=false}
}
function clearSession({message="",removeStored=true,unlinkPush=true}={}){ invalidatePublicConfigCache();
  const previousToken=token;
  authEpoch++;
  token="";me=null;data=null;employees=[];noticeShownKey="";
  const storedToken=safeStore.getItem(AUTH_TOKEN_KEY);
  if(removeStored&&(!storedToken||storedToken===previousToken))safeStore.removeItem(AUTH_TOKEN_KEY);
  clearTimeout(hideStatus.t);clearTimeout(toast.t);
  ["hello","page-today","page-month","offList","subAvailable","subList","oilList","salaryResult","employeeList","adminResult","adminSchedule","adminLeave","adminSubstitute","oilPreview","staffNoticeTitle","staffNoticeBody","staffNoticeBlocked","staffMarqueeText","offRestrictionNotice","conflictBox","scheduleProgress","shiftEmployee","subShift"].forEach(id=>{if($(id))$(id).innerHTML=""});
  ["loginPin","empEditRow","empName","empPin","empId","empMonthly","empHourly","offNote","subNote","oilStart","oilEnd","oilNote","oilPhoto","noticeTitle","noticeBody","noticeMarqueeText","blockedOffDates"].forEach(id=>{if($(id))$(id).value=""});
  if($("empRole"))$("empRole").value="staff";
  if($("empSalaryType"))$("empSalaryType").value="時薪";
  if($("subEmployee"))$("subEmployee").innerHTML='<option value="">公開徵求代班</option>';
  ["statusModal","staffNoticeModal","pushModal","staffMarquee","toast","adminTab","dataLoadStatus"].forEach(id=>{if($(id))$(id).hidden=true});
  $("appView").hidden=true;$("appView").classList.remove("data-pending");
  $("loginView").hidden=false;$("loginMsg").textContent=message;$("loginBtn").disabled=false;
  page("today");
  staffMonth=ym();staffScope="mine";staffLayout="list";staffSelected=today();
  autoState={features:[],rules:null,draft:null,employees:[],busy:false};
  ["auRules","auDraft"].forEach(id=>{if($(id))$(id).innerHTML=""});
  if($("auGenerate"))$("auGenerate").disabled=true;
  if($("auStatus"))$("auStatus").textContent="請先載入月份。";
  if(unlinkPush&&(!storedToken||storedToken===previousToken))void unlinkOneSignalUser();
}
async function logout(){
  const logoutToken=token;
  clearSession({message:"正在登出…"});
  const logoutEpoch=authEpoch;
  if(!logoutToken){$("loginMsg").textContent="已登出。";return}
  try{
    await api("logout",{token:logoutToken});
    if(authEpoch===logoutEpoch)$("loginMsg").textContent="已登出。";
  }catch(e){
    if(authEpoch===logoutEpoch)$("loginMsg").textContent="本機已退出，但伺服器登出尚未確認；網路恢復後請重新登入。";
  }
}
window.addEventListener("storage",event=>{
  if(event.key!==AUTH_TOKEN_KEY&&event.key!==null)return;
  const storedToken=safeStore.getItem(AUTH_TOKEN_KEY)||"";
  if(storedToken===token)return;
  clearSession({removeStored:false,unlinkPush:false,message:storedToken?"其他分頁已切換登入，請重新登入以確認身分。":"其他分頁已登出，請重新登入。"});
});
function showApp(){$("loginView").hidden=true;$("appView").hidden=false;$("hello").textContent=`${me.name}，你好`;$("todayText").textContent=new Date().toLocaleDateString("zh-TW",{dateStyle:"full"});$("adminTab").hidden=me.role!=="admin"}
async function refresh(month){const requestedToken=token;const r=await api("refresh",{month:month||ym()});if(token!==requestedToken)return;me=r.user;data=r;showApp();renderAll()}
async function loadSignedInData(){
 const requestedToken=token,box=$("dataLoadStatus"),button=$("retryStaffData");
 $("appView").classList.add("data-pending");box.hidden=false;button.hidden=true;
 $("dataLoadMessage").textContent="登入成功，正在載入班表與個人資料…";
 try{await refresh();if(token!==requestedToken)return;$("appView").classList.remove("data-pending");box.hidden=true}
 catch(e){if(token!==requestedToken)return;if(isSessionFailure(e))return;
 $("dataLoadMessage").textContent="已登入，但資料尚未載入。"+e.message;button.hidden=false;button.onclick=loadSignedInData;}
}
function renderAll(){renderStaffNotice();renderToday();renderMonth();renderOff();renderSubstitute();renderOil();renderSalary(data.salary)}

function noticeConfig(){return(data&&data.staffNotice)||{}}
function blockedOffDates(){return Array.isArray(noticeConfig().blockedOffDates)?noticeConfig().blockedOffDates:[]}
function formatNoticeDate(d){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(String(d||"")))return String(d||"");
  const x=new Date(d+"T00:00:00");
  const weekday=["日","一","二","三","四","五","六"][x.getDay()];
  return `${Number(d.slice(5,7))}/${Number(d.slice(8,10))}（${weekday}）`;
}
function blockedDatesHtml(dates){return dates.map(d=>`<span class="blocked-date-chip">${esc(formatNoticeDate(d))}</span>`).join("")}
function renderStaffNotice(){
  const n=noticeConfig(),dates=blockedOffDates();
  const marquee=$("staffMarquee"),marqueeText=$("staffMarqueeText");
  if(marquee&&marqueeText){
    const show=!!n.marqueeEnabled&&!!String(n.marqueeText||"").trim();
    marquee.hidden=!show;
    marqueeText.textContent=show?String(n.marqueeText):"";
  }
  const restriction=$("offRestrictionNotice");
  if(restriction){
    restriction.innerHTML=dates.length?`<div class="restriction-card"><strong>⚠️ 目前禁止排休日期</strong><div class="blocked-date-list">${blockedDatesHtml(dates)}</div></div>`:"";
  }
  validateOffDate();
  const body=String(n.body||"").trim();
  const popupKey=`${me?me.name:""}|${n.updatedAt||n.title||body}`;
  if(n.popupEnabled&&body&&noticeShownKey!==popupKey){
    noticeShownKey=popupKey;
    $("staffNoticeTitle").textContent=n.title||"員工公告";
    $("staffNoticeBody").textContent=body;
    const blocked=$("staffNoticeBlocked");
    if(dates.length){
      blocked.hidden=false;
      blocked.innerHTML=`<b>🚫 禁止排休日期</b><div class="blocked-date-list">${blockedDatesHtml(dates)}</div>`;
    }else{
      blocked.hidden=true;blocked.innerHTML="";
    }
    $("staffNoticeModal").hidden=false;
  }
}
function validateOffDate(){
  const input=$("offDate"),warning=$("offDateWarning"),btn=$("offSubmit");
  if(!input||!warning||!btn)return false;
  const d=input.value,blocked=d&&blockedOffDates().includes(d);
  warning.hidden=!blocked;
  warning.textContent=blocked?`🚫 ${formatNoticeDate(d)} 為禁止排休日，請選擇其他日期。`:"";
  btn.disabled=!!blocked;
  return !!blocked;
}
function closeStaffNotice(){if($("staffNoticeModal"))$("staffNoticeModal").hidden=true}

// Employee schedule: local view switches reuse the loaded data.
let staffMonth=ym(),staffScope='mine',staffLayout='list',staffSelected=today();
function staffRows(){return(data.schedule||[]).filter(x=>!['取消','已取消','排休'].includes(x.status)&&!String(x.timeSlot).includes('排休'))}
function staffSlot(slot){const s=String(slot||'');if(s.includes('全天'))return{label:'全天班',time:'09:00–13:00 ／ 16:00–20:00',tone:'full',end:1200};const m=s.match(/(\d{1,2}):(\d{2})\s*[~～–-]\s*(\d{1,2}):(\d{2})/);if(m)return{label:+m[1]<14?'早班':'晚班',time:s.replace(/[~～]/g,'–'),tone:+m[1]<14?'morning':'evening',end:+m[3]*60+ +m[4]};if(/早|上午/.test(s))return{label:s,time:'',tone:'morning',end:780};if(/晚|下午/.test(s))return{label:s,time:'',tone:'evening',end:1200};return{label:s||'班次',time:'',tone:'other',end:1440}}
function staffDateLabel(date){const d=new Date(date+'T00:00:00Z');return `${Number(date.slice(5,7))}/${Number(date.slice(8))}（${'日一二三四五六'[d.getUTCDay()]}）`}
function staffShift(x){const s=staffSlot(x.timeSlot);return `<div class="staff-shift ${s.tone}"><div class="staff-shift-head"><strong>${esc(s.label)}</strong><span>${esc(x.employeeName)}</span></div>${s.time?`<div class="staff-time">${esc(s.time)}</div>`:''}<small>${esc(x.status||'已排班')} · ${Number(x.actualHours??x.plannedHours??0)} 小時</small></div>`}
function staffNext(){const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date()).split(':');const now=+parts[0]*60+ +parts[1];const rows=staffRows().filter(x=>x.employeeName===me.name&&(x.date>today()||x.date===today()&&staffSlot(x.timeSlot).end>now)).sort((a,b)=>a.date.localeCompare(b.date)||staffSlot(a.timeSlot).end-staffSlot(b.timeSlot).end);if(!rows.length)return '<div class="card staff-next"><small>我的下一班</small><h2>尚無接下來的排班</h2><p>請留意班表更新；沒有班次不代表已核准休假。</p></div>';const date=rows[0].date;return `<div class="card staff-next"><small>${date===today()?'今天的班次（含進行中）':'我的下一次上班'}</small><h2>${staffDateLabel(date)}</h2>${rows.filter(x=>x.date===date).map(staffShift).join('')}<p>班次以系統目前資料為準，請留意異動通知。</p></div>`}
function renderToday(){const rows=staffRows().filter(x=>x.date===today());$('page-today').innerHTML=staffNext()+`<div class="card"><div class="staff-heading"><h2>今天一起上班</h2><span>${staffDateLabel(today())}</span></div>${rows.map(staffShift).join('')||'<p class="muted">今天尚無排班資料。</p>'}<button class="primary" id="staffOpenMonth">查看我的班表 →</button></div>`;$('staffOpenMonth').onclick=()=>page('month')}
function staffDay(date,rows,leaves,holidays){const own=rows.filter(x=>x.date===date),off=leaves.filter(x=>x.requestDate===date),holiday=holidays.find(x=>x.date===date);return `<article class="staff-day ${date===today()?'is-today':''}" id="staff-day-${date}"><header><strong>${staffDateLabel(date)}</strong>${date===today()?'<span class="staff-pill">今天</span>':date===nextDate(today())?'<span class="staff-pill">明天</span>':''}</header>${holiday?`<p class="staff-holiday">${esc(holiday.name||'連假週末')} · ${esc(holiday.kind)}</p>`:''}${own.map(staffShift).join('')}${off.map(x=>`<div class="staff-leave ${x.status==='待審核'?'pending':''}"><b>${x.status==='待審核'?'排休申請中':'已核准排休'}</b> · ${esc(x.slot)}${staffScope==='all'?' · '+esc(x.employeeName):''}</div>`).join('')}${!own.length?'<p class="muted">尚無排班</p>':''}</article>`}
function renderMonth(){const all=staffRows().filter(x=>x.date.startsWith(staffMonth)),rows=all.filter(x=>staffScope==='all'||x.employeeName===me.name),leaves=(data.offRequests||[]).filter(x=>x.requestDate.startsWith(staffMonth)&&['待審核','已核准'].includes(x.status)&&(staffScope==='all'||x.employeeName===me.name));const info=window.SAVAGE_HOLIDAYS?.entries(staffMonth),holidays=info?.days||[],days=Array.from({length:daysInMonth(staffMonth)},(_,i)=>staffMonth+'-'+String(i+1).padStart(2,'0'));const own=all.filter(x=>x.employeeName===me.name),hours=own.reduce((n,x)=>n+Number(x.actualHours??x.plannedHours??0),0);let body='';
if(staffLayout==='calendar'){const offset=new Date(staffMonth+'-01T00:00:00Z').getUTCDay();body=`<div class="staff-calendar" aria-label="月份日期">${[...'日一二三四五六'].map(x=>'<span class="staff-week">'+x+'</span>').join('')}${'<span></span>'.repeat(offset)}${days.map(date=>{const n=rows.filter(x=>x.date===date).length,l=leaves.some(x=>x.requestDate===date);return `<button data-staff-date="${date}" aria-label="${staffDateLabel(date)}，${n} 筆班次${l?'，有排休資料':''}" aria-pressed="${staffSelected===date}" class="${date===today()?'is-today':''}"><b>${Number(date.slice(8))}</b><small>${n?n+' 班':l?'排休':'—'}</small></button>`}).join('')}</div>`+staffDay(staffSelected,rows,leaves,holidays)}else{const past=days.filter(d=>d<today()),upcoming=days.filter(d=>d>=today());body=upcoming.map(d=>staffDay(d,rows,leaves,holidays)).join('')+(past.length?`<details class="staff-past" ${upcoming.length?'':'open'}><summary>較早日期（${past.length} 天）</summary>${past.map(d=>staffDay(d,rows,leaves,holidays)).join('')}</details>`:'')}
$('page-month').innerHTML=`<div class="card staff-controls"><h2>我的班表</h2><div class="staff-month-nav"><button id="staffPrev" aria-label="上個月">‹ 上月</button><strong>${staffMonth.replace('-',' 年 ')} 月</strong><button id="staffNextMonth" aria-label="下個月">下月 ›</button></div><div class="staff-options"><button data-staff-scope="mine" aria-pressed="${staffScope==='mine'}">我的班表</button><button data-staff-scope="all" aria-pressed="${staffScope==='all'}">全店班表</button><button data-staff-layout="list" aria-pressed="${staffLayout==='list'}">清單</button><button data-staff-layout="calendar" aria-pressed="${staffLayout==='calendar'}">月曆</button></div><p class="staff-summary">我本月已排 <b>${new Set(own.map(x=>x.date)).size}</b> 天 · <b>${hours.toFixed(1)}</b> 小時</p><p class="muted">假日標示供參考，是否上班以班次為準。尚無排班不代表休假。${info&&!info.supported?'此年份尚無假日資料。':''}</p></div><div class="staff-days">${body}</div>`;
const move=n=>{const d=new Date(staffMonth+'-01T00:00:00Z');d.setUTCMonth(d.getUTCMonth()+n);staffMonth=d.toISOString().slice(0,7);staffSelected=staffMonth===ym()?today():staffMonth+'-01';renderMonth()};$('staffPrev').onclick=()=>move(-1);$('staffNextMonth').onclick=()=>move(1);$('page-month').onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.staffScope){staffScope=b.dataset.staffScope;renderMonth()}else if(b.dataset.staffLayout){staffLayout=b.dataset.staffLayout;renderMonth()}else if(b.dataset.staffDate){staffSelected=b.dataset.staffDate;renderMonth()}}}

function renderOff(){$("offList").innerHTML=data.offRequests.filter(x=>x.employeeName===me.name).map(x=>`<div class="card"><b>${x.requestDate}｜${esc(x.slot)}</b> <span class="badge">${esc(x.status)}</span><div class="muted">${esc(x.note||"")}</div></div>`).join("")}

function subStatusClass(s){
  if(["待員工接受","公開徵求","待老闆核准"].includes(s))return"pending";
  if(s==="已接受")return"accepted";
  if(["已拒絕","已取消"].includes(s))return"rejected";
  if(s==="已核准")return"approved";
  return"";
}
function renderSubstitute(){
  const requests=data.substituteRequests||[];
  const mine=requests.filter(x=>x.requester===me.name||x.substituteEmployee===me.name);
  const available=requests.filter(x=>x.requester!==me.name&&(x.status==="公開徵求"||(x.status==="待員工接受"&&x.substituteEmployee===me.name)));
  const future=(data.schedule||[]).filter(x=>x.employeeName===me.name&&x.date>=today()&&!String(x.timeSlot).includes("排休")&&x.status!=="取消");
  $("subShift").innerHTML=future.length?future.map(x=>`<option value="${x.row}">${x.date}｜${esc(x.timeSlot)}｜${Number(x.actualHours??x.plannedHours??0)} 小時</option>`).join(""):`<option value="">目前沒有可申請代班的班</option>`;
  const staff=(data.activeEmployees||[]).filter(x=>x!==me.name);
  $("subEmployee").innerHTML=`<option value="">公開徵求代班</option>`+staff.map(n=>`<option>${esc(n)}</option>`).join("");
  $("subAvailable").innerHTML=available.length?available.map(x=>`
  <div class="sub-card">
    <div class="sub-head"><b>${x.date}｜${esc(x.timeSlot)}</b><span class="badge ${subStatusClass(x.status)}">${esc(x.status)}</span></div>
    <div class="sub-flow"><span>${esc(x.requester)}</span><span class="sub-arrow">→</span><span>${x.substituteEmployee?esc(x.substituteEmployee):"公開徵求"}</span></div>
    <div class="muted">${esc(x.note||"")}</div>
    <div class="sub-actions"><button class="primary" data-sub-accept="${x.row}">接受代班</button>${x.substituteEmployee===me.name?`<button class="red" data-sub-reject="${x.row}">拒絕</button>`:""}</div>
  </div>`).join(""):"目前沒有可接的代班。";
  $("subList").innerHTML=mine.length?mine.map(x=>`
  <div class="sub-card">
    <div class="sub-head"><b>${x.date}｜${esc(x.timeSlot)}</b><span class="badge ${subStatusClass(x.status)}">${esc(x.status)}</span></div>
    <div class="sub-flow"><span>原班：${esc(x.requester)}</span><span class="sub-arrow">→</span><span>代班：${x.substituteEmployee?esc(x.substituteEmployee):"尚未指定"}</span></div>
    <div class="muted">${esc(x.note||"")}</div>
    ${x.requester===me.name&&!["已核准","已取消","已拒絕"].includes(x.status)?`<div class="sub-actions"><button class="red" data-sub-cancel="${x.row}">取消申請</button></div>`:""}
  </div>`).join(""):"尚無代班紀錄。";
}

function renderOil(){$("oilList").innerHTML=data.oilRows.map(x=>`<div class="card"><b>${x.date}｜${x.km} 公里</b> <span class="badge">${money(x.amount)}</span><div class="muted">${esc(x.note||"")}</div>${x.photoUrl?`<a target="_blank" href="${esc(x.photoUrl)}">查看照片</a>`:""}</div>`).join("")}
function renderSalary(s){if(!s)return;$("salaryResult").innerHTML=`<div class="card"><h2>${s.month} 薪資明細</h2><div class="shift"><div>計薪時數</div><b>${s.hours}</b></div><div class="shift"><div>基本薪資</div><b>${money(s.basePay)}</b></div><div class="shift"><div>獎金</div><b>${money(s.bonuses)}</b></div><div class="shift"><div>里程補貼</div><b>${money(s.oilSubsidy)}</b></div><div class="shift"><div>扣款</div><b>-${money(s.deductions)}</b></div><div class="salary-total"><span>實領</span><span>${money(s.netPay)}</span></div><button id="downloadPayslip" class="primary" style="margin-top:14px">下載 PDF 薪資條</button><small class="muted">薪資條僅能下載本人資料。</small></div>`;$("downloadPayslip").onclick=downloadPayslip}
async function submitOff(){try{if(validateOffDate())throw Error("這一天設定為禁止排休，請選擇其他日期");await api("offRequest",{date:$("offDate").value,slot:$("offSlot").value,note:$("offNote").value});toast("排假申請已送出");await refresh()}catch(e){toast(e.message)}}
function toDataUrl(f){return new Promise((res,rej)=>{if(!f)return res("");const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;r.readAsDataURL(f)})}

async function submitSubstitute(){
  try{
    if(!$("subShift").value)throw Error("目前沒有可申請代班的班");
    await api("requestSubstitute",{scheduleRow:+$("subShift").value,substituteEmployee:$("subEmployee").value,note:$("subNote").value});
    toast("代班申請已送出");
    $("subNote").value="";
    await refresh();
  }catch(e){toast(e.message)}
}

async function submitOil(){try{await api("oil",{date:$("oilDate").value,start:$("oilStart").value,end:$("oilEnd").value,note:$("oilNote").value,photo:await toDataUrl($("oilPhoto").files[0])});toast("里程已送出");await refresh()}catch(e){toast(e.message)}}
async function loadSalary(){try{const r=await api("salary",{month:$("salaryMonth").value});renderSalary(r.salary)}catch(e){toast(e.message)}}
async function downloadPayslip(){try{toast("正在產生薪資條");const r=await api("downloadPayslip",{month:$("salaryMonth").value});const raw=atob(r.base64),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);const url=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"})),a=document.createElement("a");a.href=url;a.download=r.filename||"薪資條.pdf";document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),3000);toast("薪資條已下載")}catch(e){toast(e.message)}}
async function loadAdmin() {
  try {
    const [r] = await Promise.all([api("adminDashboard", {
      month: $("adminMonth").value}), getPublicConfig()]);
    
    employees = r.employees || [];

    renderEmployees();
    renderAdminSchedule(r.schedule || []);
    renderScheduleProgress(r.schedule || []);
    renderAdminLeave(r.leaveRequests || []);

    $("settingOilPrice").value =
      r.settings && r.settings.oilPrice != null
        ? r.settings.oilPrice
        : "";

    $("settingEfficiency").value =
      r.settings && r.settings.efficiency != null
        ? r.settings.efficiency
        : "";

    const notice = r.settings && r.settings.staffNotice ? r.settings.staffNotice : {};
    $("noticePopupEnabled").checked = !!notice.popupEnabled;
    $("noticeTitle").value = notice.title || "";
    $("noticeBody").value = notice.body || "";
    $("noticeMarqueeEnabled").checked = !!notice.marqueeEnabled;
    $("noticeMarqueeText").value = notice.marqueeText || "";
    $("blockedOffDates").value = Array.isArray(notice.blockedOffDates) ? notice.blockedOffDates.join("\n") : "";

    $("shiftEmployee").innerHTML = employees
      .filter(x => x.status === "在職")
      .map(x => `<option>${esc(x.name)}</option>`)
      .join("");

    const pendingSubstitutes = r.pendingSubstitutes || [];

    $("adminSubstitute").innerHTML = pendingSubstitutes.length
      ? pendingSubstitutes.map(x => `
          <div class="sub-card">
            <div class="sub-head">
              <b>${esc(x.date)}｜${esc(x.timeSlot)}</b>

              <span class="badge ${subStatusClass(x.status)}">
                ${esc(x.status)}
              </span>
            </div>

            <div class="sub-flow">
              <span>原班：${esc(x.requester)}</span>
              <span class="sub-arrow">→</span>
              <span>
                代班：${esc(x.substituteEmployee || "尚未指定")}
              </span>
            </div>

            <div class="muted">
              ${esc(x.note || "")}
            </div>

            <div class="sub-actions">
              <button
                class="primary"
                data-admin-sub="${x.row}"
                data-admin-status="已核准"
              >
                核准代班
              </button>

              <button
                class="red"
                data-admin-sub="${x.row}"
                data-admin-status="已拒絕"
              >
                拒絕
              </button>
            </div>
          </div>
        `).join("")
      : "目前沒有待審核的代班。";

    const pendingOff = r.pendingOff || [];

    const pendingOffHtml = pendingOff.length
      ? pendingOff.map(x => `
          <div class="shift">
            <div>${esc(x.requestDate)}</div>

            <div>
              <b>
                ${esc(x.employeeName)}｜${esc(x.slot)}
              </b>
            </div>

            <div>
              <button
                class="mini"
                data-off="${x.row}"
                data-status="已核准"
              >
                核准
              </button>

              <button
                class="mini red"
                data-off="${x.row}"
                data-status="已拒絕"
              >
                拒絕
              </button>
            </div>
          </div>
        `).join("")
      : "目前沒有待審核";

    const payroll = r.payroll || [];

    const payrollRows = payroll.map(x => `
      <tr>
        <td>${esc(x.name)}</td>
        <td>${x.hours}</td>
        <td>${money(x.basePay)}</td>
        <td>${money(x.bonuses)}</td>
        <td>${money(x.oilSubsidy)}</td>
        <td>${money(x.deductions)}</td>
        <td><b>${money(x.netPay)}</b></td>
      </tr>
    `).join("");

    $("adminResult").innerHTML = `
      <h3>待審核排假</h3>

      ${pendingOffHtml}

      <h3>薪資預覽</h3>

      <div class="table-wrap">
        <table>
          <tr>
            <th>員工</th>
            <th>時數</th>
            <th>基本</th>
            <th>獎金</th>
            <th>里程</th>
            <th>扣款</th>
            <th>實領</th>
          </tr>

          ${payrollRows}
        </table>
      </div>
    `;

  } catch (e) {
    console.error("載入老闆後台失敗：", e);
    toast(e.message);
  }
}
function renderEmployees(){$("employeeList").innerHTML=employees.map(x=>`<div class="shift"><div>${esc(x.id)}</div><div><b>${esc(x.name)}</b><div class="muted">${esc(x.salaryType)}｜${esc(x.status)}</div></div><div><button class="mini" data-edit-emp="${x.row}">編輯</button><button class="mini red" data-disable-emp="${x.row}">${x.status==="在職"?"停用":"恢復"}</button></div></div>`).join("")}
function getScheduleProgress(rows,month){
  const total=daysInMonth(month);
  const scheduled=(rows||[]).map(x=>String(x.date||"")).filter(d=>d.slice(0,7)===month).sort();
  const latestScheduled=scheduled.at(-1)||"";
  const saved=safeStore.getItem(progressKey(month))||"";
  const completed=[latestScheduled,saved].filter(Boolean).sort().at(-1)||"";
  const completedDay=completed?Math.min(Number(completed.slice(8,10)),total):0;
  const next=completedDay<total?`${month}-${String(completedDay+1).padStart(2,"0")}`:"";
  return{total,completed,completedDay,next,remaining:Math.max(total-completedDay,0)};
}
function renderScheduleProgress(rows){
  const month=$("adminMonth").value;
  if(!month)return;
  const p=getScheduleProgress(rows,month);
  const percent=p.total?Math.round(p.completedDay/p.total*100):0;
  $("scheduleProgress").innerHTML=`
    <div class="safe">
      <b>${p.completed?`目前已排到 ${esc(p.completed)}`:"這個月還沒開始排班"}</b>
      <div class="muted" style="margin-top:5px">完成度：${p.completedDay}／${p.total} 天（${percent}%）${p.next?`｜下一天：${esc(p.next)}`:"｜本月日期已全部完成"}</div>
      <div style="height:8px;background:#dceff2;border-radius:99px;overflow:hidden;margin-top:9px"><div style="height:100%;width:${percent}%;background:#89c8d3"></div></div>
    </div>`;
  if(p.next&&(!$('shiftDate').value||$('shiftDate').value.slice(0,7)!==month))$('shiftDate').value=p.next;
}
function renderAdminSchedule(rows){$("adminSchedule").innerHTML=`<div class="table-wrap"><table><tr><th>日期</th><th>員工</th><th>班別</th><th>時數</th><th></th></tr>${rows.map(x=>`<tr><td>${x.date}</td><td>${esc(x.employeeName)}</td><td>${esc(x.timeSlot)}</td><td>${x.plannedHours??""}</td><td><button class="mini red" data-delete-shift="${x.row}">刪除</button></td></tr>`).join("")}</table></div>`}
function renderAdminLeave(rows){$("adminLeave").innerHTML=`<div class="table-wrap"><table><tr><th>日期</th><th>員工</th><th>排休時段</th><th>狀態</th></tr>${rows.map(x=>`<tr><td>${x.requestDate}</td><td>${esc(x.employeeName)}</td><td>${esc(x.slot)}</td><td><span class="badge">${esc(x.status)}</span></td></tr>`).join("")||`<tr><td colspan="4">所選月份尚無排休資料</td></tr>`}</table></div>`}
function selectedShiftType(){return $("shiftType").value==="自訂"?$("shiftCustom").value:$("shiftType").value}
function inferredShiftHours(slot){const s=String(slot||"");if(s.includes("全天"))return 8;const m=s.match(/(\d{1,2}):(\d{2})\s*[~～-]\s*(\d{1,2}):(\d{2})/);return m?((Number(m[3])*60+Number(m[4]))-(Number(m[1])*60+Number(m[2])))/60:0}
function autoFillShiftHours(force=false){const hours=inferredShiftHours(selectedShiftType());if(hours&&(!$("shiftHours").value||force))$("shiftHours").value=hours}
async function checkConflict(){if(!$("shiftDate").value||!$("shiftEmployee").value||!selectedShiftType())return;try{const r=await api("checkScheduleConflict",{date:$("shiftDate").value,employee:$("shiftEmployee").value,timeSlot:selectedShiftType()});$("conflictBox").innerHTML=r.conflict?`<div class="warning">⚠️ ${esc(r.message)}</div>`:`<div class="safe">此日期目前沒有排假衝突</div>`;return r.conflict}catch(e){toast(e.message)}}
async function saveShift(){try{if(await checkConflict())throw Error("這個班別和排休時段衝突，已阻止誤排班");const type=selectedShiftType();await api("saveShift",{date:$("shiftDate").value,employee:$("shiftEmployee").value,timeSlot:type,hours:$("shiftHours").value});toast("排班已新增");await Promise.all([loadAdmin(),refresh()])}catch(e){toast(e.message)}}
async function finishShiftDay(){
  const date=$("shiftDate").value,month=$("adminMonth").value;
  if(!date) return toast("請先選擇排班日期");
  if(date.slice(0,7)!==month) return toast("排班日期和後台月份不同");
  safeStore.setItem(progressKey(month),date);
  const next=nextDate(date);
  if(next.slice(0,7)===month){$("shiftDate").value=next;toast(`已記錄，接著排 ${next}`)}
  else toast("這個月已排到最後一天");
  await loadAdmin();
  $("shiftDate").scrollIntoView({behavior:"smooth",block:"center"});
}
async function saveEmployee(){
  try{
    const row=$("empEditRow").value,pin=$("empPin").value.trim();
    if(!row&&!pin)throw Error("新增員工時請設定登入密碼。");
    const pinLength=Array.from(pin).length;
    if(pin&&(pinLength<8||pinLength>256))throw Error("新設定的登入密碼需為 8～256 個字元。");
    const result=await api("saveEmployee",{row,name:$("empName").value,pin,role:$("empRole").value,salaryType:$("empSalaryType").value,employeeId:$("empId").value,monthly:$("empMonthly").value,hourly:$("empHourly").value});
    invalidatePublicConfigCache(); if(handleReauthentication(result))return;
    toast(result.passwordChanged?"員工資料與密碼已更新，該員工需重新登入。":"員工資料已儲存");
    ["empEditRow","empName","empPin","empId","empMonthly","empHourly"].forEach(id=>$(id).value="");
    await loadAdmin();
  }catch(e){toast(e.message)}
}
async function saveSettings(){try{await api("saveSettings",{oilPrice:$("settingOilPrice").value,efficiency:$("settingEfficiency").value});toast("設定已儲存")}catch(e){toast(e.message)}}
async function saveStaffNotice(sendPush=false){
  try{
    const payload={
      popupEnabled:$("noticePopupEnabled").checked,
      title:$("noticeTitle").value,
      body:$("noticeBody").value,
      marqueeEnabled:$("noticeMarqueeEnabled").checked,
      marqueeText:$("noticeMarqueeText").value,
      blockedOffDates:$("blockedOffDates").value,
      sendPush
    };
    const r=await api("saveStaffNotice",payload);
    toast(sendPush?(r.pushError?`公告已儲存，但推播失敗：${r.pushError}`:`公告已儲存，已推播 ${r.pushed||0} 位員工`):"公告與禁止排休日期已儲存");
    await refresh();
    await loadAdmin();
  }catch(e){toast(e.message)}
}
window.showPublishConfirm=function(message,confirmLabel){return new Promise(function(resolve){var old=document.getElementById('publishConfirmModal');if(old)old.remove();var overlay=document.createElement('div');overlay.id='publishConfirmModal';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.style.cssText='position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px;';overlay.innerHTML='<div style="background:#fff;color:#111;border-radius:12px;max-width:480px;width:100%;padding:20px;box-shadow:0 10px 40px rgba(0,0,0,.3);"><h3 style="margin:0 0 10px;font-size:18px;">請確認</h3><p style="white-space:pre-line;margin:0 0 18px;line-height:1.6;"></p><div style="display:flex;justify-content:flex-end;gap:10px;"><button type="button" data-action="cancel" style="padding:10px 16px;border-radius:8px;border:1px solid #ccc;background:#fff;cursor:pointer;">取消</button><button type="button" data-action="confirm" style="padding:10px 16px;border-radius:8px;border:0;background:#111;color:#fff;cursor:pointer;">確認公布並通知</button></div></div>';overlay.querySelector('p').textContent=message;var confirmBtn=overlay.querySelector('[data-action="confirm"]');if(confirmLabel)confirmBtn.textContent=confirmLabel;function done(ok){overlay.remove();resolve(ok);}overlay.querySelector('[data-action="cancel"]').addEventListener('click',function(){done(false);});confirmBtn.addEventListener('click',function(){done(true);});overlay.addEventListener('click',function(ev){if(ev.target===overlay)done(false);});document.body.appendChild(overlay);confirmBtn.focus();});}; async function publishSchedule(){
  try{
    const month=$("adminMonth").value;
    if(!month)throw Error("請先選擇要公布的月份");
    const p=getScheduleProgress((data&&data.schedule)||[],month);
    if(p.remaining&& !(await showPublishConfirm(`目前進度記錄到 ${p.completed||"尚未開始"}，還有 ${p.remaining} 天未完成。仍要繼續公布嗎？`)))return;
    if(!(await showPublishConfirm(`確定公布 ${month} 班表並通知全體員工嗎？`)))return;
    showStatus("loading","正在公布班表","正在發送通知給全體員工…");
    const r=await api("publishSchedule",{month});
    showStatus("success","班表已公布",`${r.month} 班表已通知 ${r.count} 位員工。`);
    hideStatus(2200);
  }catch(e){
    showStatus("error","公布失敗",e.message);
    hideStatus(2200);
  }
}
async function exportPayroll(){try{const r=await api("exportPayroll",{month:$("adminMonth").value});const a=document.createElement("a");a.href="data:text/csv;charset=utf-8,\uFEFF"+encodeURIComponent(r.csv);a.download=`小野人薪資表_${$("adminMonth").value}.csv`;a.click()}catch(e){toast(e.message)}}
document.addEventListener("click",async e=>{let sb=e.target.closest("[data-sub-accept]");
if(sb){try{await api("respondSubstitute",{row:+sb.dataset.subAccept,action:"accept"});toast("已接受代班，等待老闆核准");await refresh()}catch(err){toast(err.message)}return}
sb=e.target.closest("[data-sub-reject]");
if(sb){try{await api("respondSubstitute",{row:+sb.dataset.subReject,action:"reject"});toast("已拒絕代班");await refresh()}catch(err){toast(err.message)}return}
sb=e.target.closest("[data-sub-cancel]");
if(sb){try{await api("cancelSubstitute",{row:+sb.dataset.subCancel});toast("已取消代班申請");await refresh()}catch(err){toast(err.message)}return}
sb=e.target.closest("[data-admin-sub]");
if(sb){try{await api("reviewSubstitute",{row:+sb.dataset.adminSub,status:sb.dataset.adminStatus});toast(sb.dataset.adminStatus==="已核准"?"代班已核准並更新班表":"已拒絕代班");await Promise.all([loadAdmin(),refresh()])}catch(err){toast(err.message)}return}
let b=e.target.closest("[data-off]");if(b){await api("reviewOff",{row:+b.dataset.off,status:b.dataset.status});await Promise.all([loadAdmin(),refresh()]);return}b=e.target.closest("[data-edit-emp]");if(b){const x=employees.find(v=>v.row==b.dataset.editEmp);if(!x)return;$("empEditRow").value=x.row;$("empName").value=x.name;$("empPin").value="";$("empRole").value=x.role;$("empSalaryType").value=x.salaryType;$("empId").value=x.id;$("empMonthly").value=x.monthly;$("empHourly").value=x.hourly;return}b=e.target.closest("[data-disable-emp]");if(b){const result=await api("toggleEmployee",{row:+b.dataset.disableEmp});invalidatePublicConfigCache(); if(handleReauthentication(result))return;await loadAdmin();return}b=e.target.closest("[data-delete-shift]");if(b){await api("deleteShift",{row:+b.dataset.deleteShift});await Promise.all([loadAdmin(),refresh()])}})
$("tabs").onclick=e=>{const b=e.target.closest("[data-page]");if(b)page(b.dataset.page)};
$("loginBtn").onclick=login;$("logoutBtn").onclick=logout;$("offSubmit").onclick=submitOff;$("subSubmit").onclick=submitSubstitute;$("oilSubmit").onclick=submitOil;$("salaryLoad").onclick=loadSalary;
$("adminLoad").onclick=loadAdmin;$("saveShift").onclick=saveShift;$("saveEmployee").onclick=saveEmployee;$("saveSettings").onclick=saveSettings;$("saveStaffNotice").onclick=()=>saveStaffNotice(false);$("saveAndPushStaffNotice").onclick=()=>saveStaffNotice(true);$("publishSchedule").onclick=publishSchedule;$("exportPayroll").onclick=exportPayroll;
$("finishShiftDay").onclick=finishShiftDay;$("closeStaffNotice").onclick=closeStaffNotice;$("offDate").onchange=validateOffDate;
$("adminMonth").onchange=()=>{const month=$("adminMonth").value,p=getScheduleProgress([],month);if(p.next)$("shiftDate").value=p.next;loadAdmin()};
$("shiftDate").onchange=checkConflict;$("shiftEmployee").onchange=checkConflict;$("shiftType").onchange=()=>{autoFillShiftHours(true);checkConflict()};$("shiftCustom").oninput=()=>{if($("shiftType").value==="自訂")autoFillShiftHours(true)};$("oilPhoto").onchange=e=>{$("oilPreview").innerHTML=e.target.files[0]?`<img class="photo" src="${URL.createObjectURL(e.target.files[0])}">`:""};
function startLogin(){const b=$("retryLoginLoad");if(b)b.disabled=true;boot().catch(e=>{$("loginMsg").textContent=e.message;toast(e.message)}).finally(()=>{if(b)b.disabled=false})}
$("retryLoginLoad").onclick=startLogin;
/* 整月自動排班，沿用 app.js 的 api、token 及老闆登入。 */
let autoState={features:[],rules:null,draft:null,employees:[],busy:false};
const au=id=>document.getElementById(id);
const auEsc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function auRun(fn){if(autoState.busy)return;autoState.busy=true;au('auWork').disabled=true;au('auStatus').textContent='處理中…';try{await fn()}catch(e){au('auStatus').textContent=e.message;toast(e.message)}finally{autoState.busy=false;au('auWork').disabled=false}}
async function auCall(action,input={}){return api('autoSchedule',{action,input})}
function auMonth(){return au('auMonth').value}
function auOptions(values,chosen){return values.map(x=>`<option value="${auEsc(x.value)}" ${x.value===chosen?'selected':''}>${auEsc(x.text)}</option>`).join('')}
function auRulesView(){const r=autoState.rules;au('auRules').innerHTML=`<h3>各班需要人數</h3><p>每週固定規則會重複套用。0 表示該天不用這個班。初始數字是範例，請先依店內需求修改。</p><div class="table-wrap"><table><thead><tr><th>班別時間</th><th>計薪時數</th>${['日','一','二','三','四','五','六'].map(d=>'<th>週'+d+'</th>').join('')}<th></th></tr></thead><tbody>${r.shifts.map((t,i)=>`<tr><td><input aria-label="班別時間" data-shift="${i}" data-field="label" value="${auEsc(t.label)}"></td><td><input aria-label="計薪時數" type="number" min="0.5" step="0.5" data-shift="${i}" data-field="hours" value="${t.hours}"></td>${t.need.map((n,d)=>`<td><input aria-label="週${d}人數" type="number" min="0" step="1" data-shift="${i}" data-day="${d}" value="${n}"></td>`).join('')}<td><button data-remove-shift="${i}">移除</button></td></tr>`).join('')}</tbody></table></div><button id="auAddShift">新增班別</button> <button id="auAddFullDay" ${r.shifts.some(t=>t.label==='全天班')?'disabled':''}>${r.shifts.some(t=>t.label==='全天班')?'已加入全天班':'新增全天班（8 小時）'}</button><p>全天班：09:00～13:00、16:00～20:00，共 8 小時。只上全天班的員工，請只勾選「全天班」。全天、早班、晚班的人數是分別需求；例如全天 1 人加早班 1 人，代表上午共需 2 人。</p><h3>員工可上班時段</h3>${r.employees.map((e,i)=>`<fieldset class="au-person"><legend><label><input type="checkbox" data-emp="${i}" data-field="enabled" ${e.enabled?'checked':''}> ${auEsc(e.name)} 參與排班</label></legend><div>可上班別 ${r.shifts.map(t=>`<label class="au-check"><input type="checkbox" data-emp="${i}" data-slot="${auEsc(t.id)}" ${e.shifts.includes(t.id)?'checked':''}>${auEsc(t.label)}</label>`).join('')}</div><div>可上星期 ${['日','一','二','三','四','五','六'].map((d,k)=>`<label class="au-check"><input type="checkbox" data-emp="${i}" data-week="${k}" ${e.days.includes(k)?'checked':''}>${d}</label>`).join('')}</div><div class="grid2"><label>每月工時上限<input type="number" min="0" step="0.5" data-emp="${i}" data-field="maxHours" value="${e.maxHours}"></label><label>最多連續上班天數<input type="number" min="1" max="31" data-emp="${i}" data-field="maxDays" value="${e.maxDays}"></label></div></fieldset>`).join('')}<label>店休日期（逗號或換行分隔）<textarea id="auClosed" placeholder="2026-10-01">${auEsc(r.closedDates.join('\n'))}</textarea></label><div id="auHolidayRules"></div><button id="auSaveRules">儲存規則</button>`;
 auHolidayView();
 au('auRules').onchange=e=>{const el=e.target;if(el.dataset.shift!==undefined){const t=r.shifts[+el.dataset.shift];if(el.dataset.day!==undefined)t.need[+el.dataset.day]=Number(el.value);else t[el.dataset.field]=el.dataset.field==='label'?el.value:Number(el.value)}if(el.dataset.emp!==undefined){const person=r.employees[+el.dataset.emp];if(el.dataset.slot!==undefined){person.shifts=el.checked?[...new Set([...person.shifts,el.dataset.slot])]:person.shifts.filter(x=>x!==el.dataset.slot)}else if(el.dataset.week!==undefined){const d=+el.dataset.week;person.days=el.checked?[...new Set([...person.days,d])]:person.days.filter(x=>x!==d)}else person[el.dataset.field]=el.type==='checkbox'?el.checked:Number(el.value)}if(el.id==='auClosed')r.closedDates=el.value.split(/[\s,，]+/).filter(Boolean);au('auStatus').textContent='規則已修改，請儲存並重新產生草稿。';};
 au('auAddFullDay').onclick=()=>{if(r.shifts.some(t=>t.label==='全天班'))return;if(r.shifts.length>=12)return toast('最多可設定 12 種班別');let id='FULL';for(let n=1;r.shifts.some(t=>t.id===id);n++)id='FULL'+n;r.shifts.push({id,label:'全天班',hours:8,need:[0,0,0,0,0,0,0]});auRulesView();au('auStatus').textContent='已加入全天班：請設定各星期需求人數、勾選員工可上全天班，再儲存規則。';};
 au('auAddShift').onclick=()=>{r.shifts.push({id:'S'+Date.now(),label:'10:00~14:00',hours:4,need:[0,0,0,0,0,0,0]});auRulesView()};
 au('auRules').querySelectorAll('[data-remove-shift]').forEach(b=>b.onclick=()=>{const id=r.shifts[+b.dataset.removeShift].id;r.shifts.splice(+b.dataset.removeShift,1);r.employees.forEach(e=>e.shifts=e.shifts.filter(x=>x!==id));Object.values(r.dateOverrides||{}).forEach(o=>delete o.need[id]);auRulesView()});
 au('auSaveRules').onclick=()=>auRun(async()=>{auCheckDateSupport();await auCall('rules',{rules:r});au('auStatus').textContent='規則已儲存，下個月也可沿用。'});
}
function auDraftView(){const d=autoState.draft,box=au('auDraft');if(!d){box.innerHTML='<p>尚未產生草稿。</p>';return}const done=d.status==='confirmed',r=autoState.rules;box.innerHTML=`<h3>${auEsc(d.month)} ${done?'已寫入正式班表':'班表草稿'}</h3><p>下表是本次新增班次；正式班表的既有班次會保留。修改員工會自動鎖定，重新產生時只重排未鎖定的草稿班)次。</p><div class="au-summary">${(d.summary||[]).map(s=>`<span class="badge">${auEsc(s.name)}：${s.hours}／${s.maxHours} 小時</span>`).join(' ')}</div><p id="auDirty" class="warning" hidden>草稿已修改，請按「檢查並儲存草稿」更新缺人提示與工時。</p><div class="table-wrap"><table><tr><th>日期</th><th>班別</th><th>員工</th><th>鎖定</th><th></th></tr>${d.assignments.map((a,i)=>`<tr><td>${auEsc(a.date)}${auHolidayBadge(a.date)}</td><td>${auEsc(r.shifts.find(t=>t.id===a.shift)?.label||a.shift)}</td><td><select aria-label="排班員工" data-au-person="${i}" ${done?'disabled':''}>${auOptions(r.employees.filter(e=>e.enabled).map(e=>({value:e.name,text:e.name})),a.name)}</select></td><td><input aria-label="鎖定班次" type="checkbox" data-au-lock="${i}" ${a.locked?'checked':''} ${done?'disabled':''}></td><td><button data-au-delete="${i}" ${done?'disabled':''}>移除</button></td></tr>`).join('')}</table></div><p>店休設定只影響本次新增班次；正式班表的既有班次仍保留，請另行檢查。國定假日標示不會自動調移員工休假或更改薪資。</p><h3>缺人時段：${d.gaps.length} 筆</h3>${d.gaps.map(g=>`<div class="warning">${auEsc(g.date)} ${auEsc(r.shifts.find(t=>t.id===g.shift)?.label||g.shift)} 缺 ${g.missing} 人<br><small>${auEsc(g.reasons)}</small></div>`).join('')||'<p>目前需求已排滿。</p>'}${done?'':`<div class="grid3"><label>日期<input id="auManualDate" type="date" min="${d.month}-01" max="${d.month}-${daysInMonth(d.month)}"></label><label>班別<select id="auManualShift">${auOptions(r.shifts.map(t=>({value:t.id,text:t.label})))}</select></label><label>員工<select id="auManualName">${auOptions(r.employees.filter(e=>e.enabled).map(e=>({value:e.name,text:e.name})))}</select></label></div><button id="auManualAdd">加入指定班次並鎖定</button><div class="au-actions"><button id="auReview">檢查並儲存草稿</button><button id="auConfirm" class="primary">確認寫入正式班表</button></div><label class="au-check"><input id="auAllowGaps" type="checkbox"> 我已檢查，允許保留缺人時段</label><p>確認後員工即可看到新班次。需要推播時，使用原本的「公布班表並通知全體員工」。</p>`}`;
 if(done)return;
 const dirty=()=>au('auDirty').hidden=false;
 box.querySelectorAll('[data-au-person]').forEach(el=>el.onchange=()=>{const a=d.assignments[+el.dataset.auPerson];a.name=el.value;a.locked=true;auDraftView();dirty()});
 box.querySelectorAll('[data-au-lock]').forEach(el=>el.onchange=()=>{d.assignments[+el.dataset.auLock].locked=el.checked;dirty()});
 box.querySelectorAll('[data-au-delete]').forEach(el=>el.onclick=()=>{d.assignments.splice(+el.dataset.auDelete,1);auDraftView();dirty()});
 au('auManualAdd').onclick=()=>{const date=au('auManualDate').value;if(date.slice(0,7)!==d.month)return toast('請選擇本月日期');d.assignments.push({date,shift:au('auManualShift').value,name:au('auManualName').value,locked:true});auDraftView();dirty()};
 au('auReview').onclick=()=>auRun(async()=>{const x=await auCall('review',{month:d.month,id:d.id,assignments:d.assignments});autoState.draft=x.draft;auDraftView();au('auStatus').textContent='草稿已檢查及儲存。'});
 au('auConfirm').onclick=()=>auRun(async()=>{auCheckDateSupport();const allowGaps=au('auAllowGaps').checked;const x=await auCall('review',{month:d.month,id:d.id,assignments:d.assignments});autoState.draft=x.draft;auDraftView();if(x.draft.gaps.length&&!allowGaps)throw Error('仍有缺人時段，請調整或勾選允許缺額。');if(!(await showPublishConfirm('確認將 '+d.month+' 草稿寫入正式班表？員工將可看到新增班次。'))){au('auStatus').textContent='草稿已儲存，尚未寫入正式班表。';return}const result=await auCall('confirm',{month:d.month,id:d.id,assignments:x.draft.assignments,allowGaps});autoState.draft.status='confirmed';auDraftView();au('auStatus').textContent='已新增 '+(result.count||0)+' 筆正式班次。';await Promise.all([loadAdmin(),refresh()]);});
}
au('auLoad').onclick=()=>auRun(async()=>{const x=await auCall('load',{month:auMonth()});autoState.features=x.features||[];autoState.rules=x.rules;autoState.employees=x.employees;const names=new Set(x.employees.map(e=>e.name));autoState.rules.employees=autoState.rules.employees.filter(e=>names.has(e.name));for(const e of x.employees)if(!autoState.rules.employees.some(v=>v.name===e.name))autoState.rules.employees.push({name:e.name,enabled:false,shifts:[],days:[0,1,2,3,4,5,6],maxHours:200,maxDays:6});autoState.draft=x.draft;auRulesView();auDraftView();au('auGenerate').disabled=false;au('auStatus').textContent='已載入。先確認規則，再產生草稿。'});
au('auGenerate').onclick=()=>auRun(async()=>{if(!autoState.rules)throw Error('請先載入規則');if(autoState.draft&&autoState.draft.month!==auMonth())throw Error('月份已變更，請先重新載入');auCheckDateSupport();await auCall('rules',{rules:autoState.rules});const x=await auCall('generate',{month:auMonth(),fixed:autoState.draft?.assignments||[]});autoState.draft=x.draft;auDraftView();au('auStatus').textContent='草稿已產生。尚未寫入正式班表。';});
au('auMonth').value=ym();au('auMonth').onchange=()=>{autoState.draft=null;autoState.rules=null;au('auRules').innerHTML='';au('auDraft').innerHTML='';au('auGenerate').disabled=true;au('auStatus').textContent='請載入所選月份';};

function auCheckDateSupport(){if(Object.keys(autoState.rules.dateOverrides||{}).length&&!autoState.features.includes('dateOverrides-v1'))throw Error('後端尚未更新指定日期排班功能，已停止儲存／產生，避免忽略你的設定。');}
function auHolidayBadge(date){const h=window.SAVAGE_HOLIDAYS?.entries(date.slice(0,7)).days.find(x=>x.date===date);return h?'<br><small>'+auEsc(h.name||'連假週末')+' · '+auEsc(h.kind)+'</small>':'';}
function auHolidayView(){
 const r=autoState.rules,box=au('auHolidayRules'),month=auMonth(),info=window.SAVAGE_HOLIDAYS?.entries(month);
 const supported=autoState.features.includes('dateOverrides-v1');
 const dates=new Map((info?.days||[]).map(d=>[d.date,d]));
 Object.keys(r.dateOverrides||{}).filter(d=>d.startsWith(month)).forEach(date=>{if(!dates.has(date))dates.set(date,{date,name:'指定日期',kind:''});});
 box.innerHTML=`<h3>國定假日與連假安排</h3><p>${info?.supported?'假日資料：2026、2027 年；核對日期 2026-09-29。':'此年份尚無核對完成的假日資料，不能視為沒有假日；請自行新增指定日期。'} <a href="https://data.gov.tw/dataset/14718" target="_blank" rel="noopener">官方日曆來源</a></p><p>連假及政府機關補假僅供參考。店面是否營業由你設定；員工補假、出勤及薪資需另行處理。</p>${(info?.breaks||[]).map(b=>`<span class="badge">${b.start}～${b.end}（${b.length} 天參考連假）</span>`).join(' ')}${supported?'':'<p class="warning">後端尚未支援指定日期人數，目前可查看假日；設定功能需更新後端後使用。</p>'}<div class="table-wrap"><table><thead><tr><th>日期／假日</th><th>營業安排</th>${r.shifts.map(t=>'<th>'+auEsc(t.label)+'人數</th>').join('')}</tr></thead><tbody>${[...dates.values()].sort((a,b)=>a.date.localeCompare(b.date)).map(h=>{const o=(r.dateOverrides||{})[h.date],dow=new Date(h.date+'T00:00:00Z').getUTCDay(),closed=r.closedDates.includes(h.date);return `<tr><td>${h.date}（${'日一二三四五六'[dow]}）<br>${auEsc(h.name||'連假週末')}<br><small>${auEsc(h.kind)}${closed?' · 已列店休，優先不排班':''}</small></td><td><select aria-label="${h.date}營業安排" data-holiday-date="${h.date}" ${supported?'':'disabled'}>${auOptions([{value:'weekly',text:'沿用每週規則'},{value:'open',text:'營業／指定人數'},{value:'closed',text:'店休'}],o?.mode||'weekly')}</select></td>${r.shifts.map(t=>`<td><input aria-label="${h.date} ${auEsc(t.label)}人數" type="number" min="0" max="50" step="1" data-holiday-need="${h.date}" data-holiday-shift="${auEsc(t.id)}" value="${o?.need?.[t.id]??t.need[dow]}" ${!supported||o?.mode!=='open'||closed?'disabled':''}></td>`).join('')}</tr>`}).join('')}</tbody></table></div><label>新增其他指定日期<input id="auSpecialDate" type="date" min="${month}-01" max="${month}-${daysInMonth(month)}"></label><button id="auAddSpecial" ${supported?'':'disabled'}>新增指定日期</button><p>選「店休」不會刪除原本已排班次。設定後請儲存規則，並重新產生草稿。</p>`;
 box.onchange=e=>{e.stopPropagation();const el=e.target;r.dateOverrides=r.dateOverrides||{};if(el.dataset.holidayDate){const date=el.dataset.holidayDate;if(el.value==='weekly')delete r.dateOverrides[date];else r.dateOverrides[date]={mode:el.value,need:r.dateOverrides[date]?.need||{}};auHolidayView();}else if(el.dataset.holidayNeed){const n=Number(el.value);if(el.value===''||!Number.isInteger(n)||n<0||n>50){toast('人數需為 0～50 的整數');auHolidayView();return;}r.dateOverrides[el.dataset.holidayNeed].need[el.dataset.holidayShift]=n;}au('auStatus').textContent='日期設定已修改，請儲存規則並重新產生草稿。';};
 au('auAddSpecial').onclick=()=>{const date=au('auSpecialDate').value;if(!date||date.slice(0,7)!==month)return toast('請選擇本月日期');r.dateOverrides=r.dateOverrides||{};if(!r.dateOverrides[date])r.dateOverrides[date]={mode:'open',need:{}};auHolidayView();au('auStatus').textContent='已加入指定日期，請設定並儲存規則。';};
}

// Immediate progress feedback; prevent repeated clicks while an action is pending.
for(const id of ['offSubmit','subSubmit','oilSubmit','salaryLoad','adminLoad','saveShift','saveEmployee','saveSettings','saveStaffNotice','saveAndPushStaffNotice','exportPayroll','finishShiftDay']){
 const button=$(id);if(!button||!button.onclick)continue;const action=button.onclick;
 button.onclick=async function(event){if(button.dataset.working)return;const label=button.textContent;button.dataset.working='1';button.disabled=true;button.textContent='處理中…';button.setAttribute('aria-busy','true');try{return await action.call(this,event)}catch(error){toast(error.message)}finally{delete button.dataset.working;button.disabled=false;button.textContent=label;button.removeAttribute('aria-busy')}};
}

startLogin();
})();

/* UI fixes + monthly auto-draft approval (DOM only; data logic unchanged) */
(()=>{
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let skipConfirmUntil=0,autoChecked=false;
/* 已移除 nativeConfirm：公布與推播改用頁內自訂確認，不再使用原生 confirm。 */
function peopleCount(){
 const names=new Set();
 document.querySelectorAll('[data-au-person]').forEach(e=>{if(e.value)names.add(e.value)});
 if(names.size)return names.size;
 const sel=$('shiftEmployee');
 if(sel&&sel.options.length)return [...sel.options].filter(o=>o.value).length;
 const list=$('employeeList');
 if(list&&list.children.length)return list.children.length;
 return 0;
}
function peopleText(){const n=peopleCount();return n?`${n} 位員工`:'全體員工';}
function monthText(id){const e=$(id);return e&&e.value?e.value:new Date().toISOString().slice(0,7);}
/* 已移除 suppressNextConfirm：不再覆寫 window.confirm。 *//* 已移除 suppressNextConfirm：不再覆寫 window.confirm。 */
document.addEventListener('click',async e=>{
 const b=e.target.closest('button');if(!b||b.disabled)return;
 const t=b.textContent.trim();
 const isPublish=b.id==='publishSchedule'||t.includes('公布班表');
 const isPush=b.id==='saveAndPushStaffNotice'||t.includes('推播全員');
 if(isPublish)b.classList.add('btn-publish');
 if(isPush)b.classList.add('btn-push-all');
 if(!isPublish&&!isPush)return;
 if(Date.now()<skipConfirmUntil){skipConfirmUntil=0;return;}
 const msg=isPublish?`確定公布 ${monthText('adminMonth')} 班表給 ${peopleText()}？\n公布後員工會收到通知。`:`確定將公告推播給 ${peopleText()}？\n月份：${new Date().toISOString().slice(0,7)}\n推播後無法收回。`;
 if(isPublish)return;e.preventDefault();e.stopImmediatePropagation();if(!(await window.showPublishConfirm(msg,'確認推播')))return;skipConfirmUntil=Date.now()+120000;b.click();
 /* 公布流程改由 publishSchedule 的頁內確認處理。 */
},true);
function enhanceButtons(){document.querySelectorAll('button').forEach(b=>{const t=b.textContent.trim();if(b.id==='publishSchedule'||t.includes('公布班表'))b.classList.add('btn-publish');if(b.id==='saveAndPushStaffNotice'||t.includes('推播全員'))b.classList.add('btn-push-all');});}
function enhanceAdminNav(){
 const page=$('page-admin');if(!page)return;
 const rules=[['admin-auto','自動排班',/自動排班/],['admin-notice','公告',/員工公告|公告/],['admin-employees','員工',/員工管理/],['admin-schedule','排班',/排班管理/],['admin-leave','排休',/排休/],['admin-substitute','代班',/代班/],['admin-payroll','薪資',/排假審核與薪資/]];
 const found={};
 page.querySelectorAll('.card,section').forEach(card=>{
  const h=card.querySelector('h2,h3');if(!h)return;
  for(const[id,label,re]of rules){if(!found[id]&&re.test(h.textContent)){if(!card.id)card.id=id;found[id]=card.id;break;}}
 });
 let nav=$('adminSubnav');
 if(!nav){nav=document.createElement('nav');nav.id='adminSubnav';nav.className='admin-subnav';nav.setAttribute('aria-label','老闆後台子導覽');page.prepend(nav);}
 const items=rules.filter(([id])=>found[id]);
 const html=items.map(([id,label])=>`<a href="#${found[id]}">${label}<span class="pending-badge" data-pending="${id}"></span></a>`).join('');
 if(nav.innerHTML!==html)nav.innerHTML=html;
 const uniq=sel=>new Set([...document.querySelectorAll(sel)].map(e=>e.dataset.off||e.dataset.adminSub)).size;
 const draft=$('auDraft');
 const counts={'admin-leave':uniq('[data-off]'),'admin-substitute':uniq('[data-admin-sub]'),'admin-auto':draft&&/草稿/.test(draft.textContent)&&!/已寫入正式班表|已確認/.test(draft.textContent)&&!/尚未產生草稿/.test(draft.textContent)?1:0};
 nav.querySelectorAll('[data-pending]').forEach(s=>{const n=counts[s.dataset.pending]||0;s.textContent=n;s.classList.toggle('show',n>0);});
}
function enhanceSalary(){
 const box=$('adminResult');if(!box)return;
 const table=box.querySelector('table');if(!table||table.dataset.enhanced)return;
 const heads=[...table.querySelectorAll('tr:first-child th')].map(th=>th.textContent.trim());
 if(!heads.some(h=>h.includes('實領')))return;
 table.classList.add('salary-table');table.dataset.enhanced='1';
 let total=0,count=0;
 table.querySelectorAll('tbody tr').forEach(tr=>{const cells=[...tr.querySelectorAll('td')];cells.forEach((td,i)=>td.dataset.label=heads[i]||'');const last=cells[cells.length-1];if(last){const n=Number(last.textContent.replace(/[^0-9.-]/g,''));if(Number.isFinite(n)){total+=n;count++;}}});
 const fmt=n=>'$'+Math.round(n).toLocaleString('zh-TW');
 let foot=table.querySelector('tfoot');if(!foot){foot=document.createElement('tfoot');table.appendChild(foot);}
 foot.innerHTML=`<tr><td data-label="合計">實領總計（${count} 人）</td><td data-label="實領總計">${fmt(total)}</td></tr>`;
 const summary=document.createElement('div');summary.className='salary-summary';summary.innerHTML=`<span>共 ${count} 人</span><span>實領總計 ${fmt(total)}</span>`;
 table.before(summary);
}
function draftMonth(){const d=$('auDraft');const m=d&&d.textContent.match(/\d{4}-\d{2}/);return m?m[0]:monthText('auMonth');}
async function approveAndPublish(){
 const month=draftMonth();
 if(!(await window.showPublishConfirm(`確定核准 ${month} 自動排班草稿並公布給 ${peopleText()}？`)))return;
 const confirmBtn=$('auConfirm');if(!confirmBtn)return;
 confirmBtn.click();
 for(let i=0;i<60;i++){
  await new Promise(r=>setTimeout(r,1000));
  const d=$('auDraft');
  if(d&&/已寫入正式班表/.test(d.textContent)){
   const adminMonth=$('adminMonth');if(adminMonth)adminMonth.value=month;
   const publish=[...document.querySelectorAll('button')].find(b=>b.id==='publishSchedule'||b.textContent.trim().includes('公布班表'));
   skipConfirmUntil=Date.now()+120000;
   if(publish)publish.click();
   return;
  }
 }
}
function enhanceDraftBanner(){
 const panel=$('autoSchedulePanel'),draft=$('auDraft');if(!panel||!draft)return;
 const pending=/草稿/.test(draft.textContent)&&!/已寫入正式班表|已確認|尚未產生草稿/.test(draft.textContent);
 let banner=$('autoDraftBanner');
 if(!pending){if(banner)banner.remove();return;}
 if(banner)return;
 banner=document.createElement('div');banner.id='autoDraftBanner';banner.className='auto-draft-banner';
 banner.innerHTML=`<strong>📋 ${esc(draftMonth())} 排班草稿已自動產生，待老闆核准</strong><br>系統已依現有規則與排休申請產生草稿，請檢查後一鍵確認並公布。<button type="button" class="btn-publish" id="approvePublishDraft">✅ 一鍵核准並公布</button>`;
 draft.before(banner);
 $('approvePublishDraft').onclick=approveAndPublish;
}
function autoLoadNextMonthDraft(){
 if(autoChecked)return;
 const page=$('page-admin');
 if(!page||page.hidden||page.offsetParent===null)return;
 const now=new Date();
 if(now.getDate()<25)return;
 const auMonth=$('auMonth'),auLoad=$('auLoad');
 if(!auMonth||!auLoad)return;
 autoChecked=true;
 const next=new Date(now.getFullYear(),now.getMonth()+1,1);
 const value=`${next.getFullYear()}-${String(next.getMonth()+1).padStart(2,'0')}`;
 if(auMonth.value!==value){auMonth.value=value;auMonth.dispatchEvent(new Event('change',{bubbles:true}));}
 auLoad.click();
}
function enhance(){enhanceButtons();enhanceAdminNav();enhanceSalary();enhanceDraftBanner();autoLoadNextMonthDraft();}
new MutationObserver(()=>{clearTimeout(window.__uiFixTimer);window.__uiFixTimer=setTimeout(enhance,150);}).observe(document.body,{childList:true,subtree:true});
document.addEventListener('DOMContentLoaded',enhance);
setInterval(enhance,3000);
enhance();
})();
