import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import test from 'node:test';

// Functional tests use only an in-memory transport and DOM. No network is used.
const repoRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repos=['savage-staff-system','savage-staff-app'];
const frontendDirectories={
  'savage-staff-system':repoRoot,
  'savage-staff-app':process.env.SAVAGE_STAFF_APP_DIR
    ? path.resolve(process.env.SAVAGE_STAFF_APP_DIR)
    : path.resolve(repoRoot,'..','savage-staff-app')
};
const payload=(name,token='')=>({ok:true,user:{name,role:'admin',employeeId:'TEST-'+name},token,
  schedule:[],offRequests:[],oilRows:[],substituteRequests:[],activeEmployees:[],staffNotice:{},
  salary:{month:'2026-12',name,salaryType:'時薪',hours:0,basePay:0,bonuses:0,oilSubsidy:0,deductions:0,netPay:0}});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const response=data=>({ok:true,status:200,text:async()=>JSON.stringify(data)});

class MemoryStorage {
  constructor(){this.values=new Map()}
  getItem(k){return this.values.has(k)?this.values.get(k):null}
  setItem(k,v){this.values.set(k,String(v))}
  removeItem(k){this.values.delete(k)}
}
class FakeElement {
  constructor(id,doc){this.id=id;this.doc=doc;this.value='';this.hidden=false;this.disabled=false;this.dataset={};this.files=[];this.checked=false;this._html='';this._text='';this.classes=new Set();this.listeners={};
    this.classList={add:(...names)=>names.forEach(n=>this.classes.add(n)),remove:(...names)=>names.forEach(n=>this.classes.delete(n)),contains:n=>this.classes.has(n),toggle:(n,on)=>{const enable=on??!this.classes.has(n);enable?this.classes.add(n):this.classes.delete(n);return enable}}}
  set innerHTML(v){this._html=String(v);this._text='';for(const m of this._html.matchAll(/id="([^"]+)"/g))this.doc.ensure(m[1])}
  get innerHTML(){return this._html}
  set textContent(v){this._text=String(v);this._html=''}
  get textContent(){return this._text}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn)}
  setAttribute(){}
  removeAttribute(){}
  querySelectorAll(){return []}
  appendChild(){}
  click(){}
  remove(){}
}
function makeHarness(repo,{storage=new MemoryStorage(),transport}={}){
  const html=readFileSync(path.join(frontendDirectories[repo],'index.html'),'utf8');
  const elements=new Map(),documentListeners={},windowListeners={},requests=[];
  const document={
    ensure(id){if(!elements.has(id))elements.set(id,new FakeElement(id,document));return elements.get(id)},
    getElementById(id){return elements.get(id)||null},
    querySelectorAll(selector){if(selector==='.page')return [...elements.values()].filter(e=>e.id.startsWith('page-'));if(selector==='.tabs button')return tabs;return []},
    addEventListener(name,fn){(documentListeners[name]??=[]).push(fn)},
    createElement(){return new FakeElement('',document)}
  };
  for(const m of html.matchAll(/id="([^"]+)"/g))document.ensure(m[1]);
  const tabs=[...html.matchAll(/<button[^>]*data-page="([^"]+)"/g)].map(m=>{const e=new FakeElement('tab-'+m[1],document);e.dataset.page=m[1];return e});
  document.body=new FakeElement('body',document);
  document.ensure('page-today').classList.add('active');
  const window={SAVAGE_CONFIG:{API_URL:'https://payroll.test.invalid/api'},localStorage:storage,OneSignalDeferred:[],
    addEventListener(name,fn){(windowListeners[name]??=[]).push(fn)},matchMedia:()=>({matches:false}),scrollTo(){}};
  let sequence=0;
  const defaultTransport=async request=>{
    if(request.mode==='publicConfig')return {ok:true,users:['TestA','TestB']};
    if(request.mode==='login')return payload(request.name,`test-session-${request.name}-${++sequence}`);
    if(request.mode==='refresh')return payload(request.token.includes('TestB')?'TestB':'TestA');
    if(request.mode==='adminDashboard')return {ok:true,employees:[{row:2,name:'TestA',id:'TEST-A',status:'在職',salaryType:'時薪',role:'admin'}],schedule:[],leaveRequests:[],settings:{},payroll:[]};
    if(request.mode==='salary')return {ok:true,salary:payload('TestA').salary};
    return {ok:true};
  };
  const fetch=async (url,options)=>{
    assert.equal(url,window.SAVAGE_CONFIG.API_URL);
    const body=JSON.parse(options.body);requests.push(body);
    const result=transport?await transport(body,defaultTransport):await defaultTransport(body);
    return response(result);
  };
  let nextTimer=1;const timers=new Map();
  const context={window,document,localStorage:storage,navigator:{userAgent:'functional-test',maxTouchPoints:0},fetch,
    AbortController,Error,TypeError,Intl,Date,URL,Blob,Uint8Array,Set,Map,console:{log(){},warn(){}},
    setTimeout(fn,delay){const id=nextTimer++;timers.set(id,{fn,delay});return id},clearTimeout(id){timers.delete(id)},
    requestAnimationFrame(fn){fn()},confirm:()=>true,atob:s=>Buffer.from(s,'base64').toString('binary')};
  let source=readFileSync(path.join(frontendDirectories[repo],'app.js'),'utf8');
  source=source.replace(/\nstartLogin\(\);\n\}\)\(\);/, '\n})();').replace(/\nboot\(\)\.catch\(e=>toast\(e\.message\)\);\n\}\)\(\);/, '\n})();');
  const end=source.lastIndexOf('})();');
  assert.ok(end>0);
  source=source.slice(0,end)+`window.testHooks={login,logout,api,clearSession,boot,loadSalary,loadAdmin,saveEmployee,page,handleReauthentication,getState:()=>({token,me,data,employees,authEpoch})};\n`+source.slice(end);
  vm.runInNewContext(source,context,{filename:path.join(repo,'app.js')});
  const hooks=window.testHooks;
  const el=id=>{const result=document.getElementById(id);assert.ok(result,`missing element ${id}`);return result};
  return {hooks,el,storage,requests,timers,html,windowListeners,documentListeners,
    async login(name='TestA',pin='1234'){el('loginName').value=name;el('loginPin').value=pin;await hooks.login()},
    dispatchStorage(){for(const fn of windowListeners.storage||[])fn({key:'savage_token'})},
    async flushPush(){
      const calls=[];const oneSignal={login:async id=>calls.push(['login',id]),logout:async()=>calls.push(['logout']),User:{addTags:async tags=>calls.push(['tags',tags.employee_name])}};
      const queued=window.OneSignalDeferred.splice(0);const pending=[];
      for(const fn of queued)pending.push(fn(oneSignal));await Promise.all(pending);return calls;
    },
    async toggleEmployee(){const target={closest:selector=>selector==='[data-disable-emp]'?{dataset:{disableEmp:'2'}}:null};for(const fn of documentListeners.click||[])await fn({target})}
  };
}

for(const repo of repos){
  if(repo==='savage-staff-app'&&['app.js','index.html'].some(file=>!existsSync(path.join(frontendDirectories[repo],file)))){
    test('savage-staff-app: sibling frontend functional tests',{
      skip:'Sibling app.js/index.html are absent. Clone savage-staff-app beside this repository or set SAVAGE_STAFF_APP_DIR to run its 18 unchanged tests.'
    },()=>{});
    continue;
  }
  test(`${repo}: normal login accepts an existing short password and clears the input`,async()=>{
    const h=makeHarness(repo);await h.login();
    assert.equal(h.hooks.getState().me.name,'TestA');
    assert.match(h.storage.getItem('savage_token'),/^test-session-TestA-/);
    assert.equal(h.el('loginPin').value,'');assert.equal(h.el('appView').hidden,false);
    assert.equal(h.requests.find(x=>x.mode==='login').pin,'1234');
    assert.equal([...h.timers.values()].some(x=>x.delay===900),false);
  });
  test(`${repo}: logout clears private state immediately and revokes the previous session`,async()=>{
    const wait=deferred();const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='logout'?wait.promise:normal(r)});
    await h.login();await h.hooks.loadAdmin();h.hooks.page('admin');
    const oldToken=h.hooks.getState().token;h.el('empPin').value='temporary-test-value';h.el('salaryResult').innerHTML='old-test-salary';
    const pending=h.hooks.logout();
    assert.equal(h.hooks.getState().token,'');assert.equal(h.hooks.getState().me,null);assert.equal(h.hooks.getState().employees.length,0);
    assert.equal(h.storage.getItem('savage_token'),null);assert.equal(h.el('appView').hidden,true);
    assert.equal(h.el('salaryResult').innerHTML,'');assert.equal(h.el('adminResult').innerHTML,'');assert.equal(h.el('employeeList').innerHTML,'');assert.equal(h.el('empPin').value,'');
    assert.equal(h.el('page-today').classList.contains('active'),true);assert.equal(h.el('page-admin').classList.contains('active'),false);
    assert.equal(h.requests.at(-1).mode,'logout');assert.equal(h.requests.at(-1).token,oldToken);
    wait.resolve({ok:true});await pending;assert.equal(h.el('loginMsg').textContent,'已登出。');
  });
  test(`${repo}: a failed logout remains locally signed out and accurately reports uncertainty`,async()=>{
    const h=makeHarness(repo,{transport:(r,normal)=>{if(r.mode==='logout')throw new TypeError('offline');return normal(r)}});
    await h.login();await h.hooks.logout();
    assert.equal(h.hooks.getState().token,'');assert.equal(h.el('appView').hidden,true);
    assert.match(h.el('loginMsg').textContent,/本機已退出.*伺服器登出尚未確認/);
  });
  test(`${repo}: a previous account's late salary response does not change the new account's view`,async()=>{
    const wait=deferred();const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='salary'?wait.promise:normal(r)});
    await h.login();const pending=h.hooks.loadSalary();await h.login('TestB');
    const newView=h.el('salaryResult').innerHTML;
    wait.resolve({ok:true,salary:{...payload('OldFixture').salary,netPay:987654321}});await pending;
    assert.equal(h.hooks.getState().me.name,'TestB');assert.equal(h.el('salaryResult').innerHTML,newView);
  });
  test(`${repo}: a previous account's late session error does not sign out the new account`,async()=>{
    const wait=deferred();const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='salary'?wait.promise:normal(r)});
    await h.login();const pending=h.hooks.loadSalary();await h.login('TestB');const token=h.hooks.getState().token;
    wait.resolve({ok:false,code:'SESSION_REVOKED',message:'請重新登入。'});await pending;
    assert.equal(h.hooks.getState().token,token);assert.equal(h.hooks.getState().me.name,'TestB');assert.equal(h.el('appView').hidden,false);
  });
  test(`${repo}: a pending login cannot reopen the application after logout`,async()=>{
    const wait=deferred();const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='login'?wait.promise:normal(r)});
    const pending=h.login();await h.hooks.logout();wait.resolve(payload('TestA','test-session-late'));await pending;
    assert.equal(h.hooks.getState().token,'');assert.equal(h.el('appView').hidden,true);assert.equal(h.storage.getItem('savage_token'),null);
  });
  test(`${repo}: a current session expiry returns to login without calling logout recursively`,async()=>{
    const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='salary'?{ok:false,code:'SESSION_EXPIRED',message:'登入已逾時'}:normal(r)});
    await h.login();await h.hooks.loadSalary();
    assert.equal(h.hooks.getState().token,'');assert.equal(h.el('salaryResult').innerHTML,'');assert.equal(h.el('appView').hidden,true);
    assert.equal(h.requests.some(r=>r.mode==='logout'),false);assert.equal(h.el('loginMsg').textContent,'登入已逾時');
  });
  test(`${repo}: a temporary data network error preserves the valid local session`,async()=>{
    const h=makeHarness(repo,{transport:(r,normal)=>{if(r.mode==='salary')throw new TypeError('offline');return normal(r)}});
    await h.login();const token=h.hooks.getState().token;await h.hooks.loadSalary();
    assert.equal(h.hooks.getState().token,token);assert.equal(h.storage.getItem('savage_token'),token);assert.equal(h.el('appView').hidden,false);
    assert.match(h.el('toast').textContent,/無法連接員工系統/);
  });
  test(`${repo}: a boot network failure does not remove a stored session`,async()=>{
    const storage=new MemoryStorage();storage.setItem('savage_token','test-existing-session');
    const h=makeHarness(repo,{storage,transport:(r,normal)=>{if(r.mode==='refresh')throw new TypeError('offline');return normal(r)}});
    await assert.rejects(()=>h.hooks.boot(),/無法連接員工系統/);
    assert.equal(h.storage.getItem('savage_token'),'test-existing-session');assert.equal(h.requests.some(r=>r.mode==='logout'),false);
  });
  test(`${repo}: login timeout is not labeled as a password error`,async()=>{
    const h=makeHarness(repo,{transport:r=>{if(r.mode==='login'){const e=new Error('timeout');e.name='AbortError';throw e}return {ok:true}}});
    await h.login();assert.equal(h.el('statusTitle').textContent,'登入未完成');assert.match(h.el('loginMsg').textContent,/伺服器回應超過45秒/);
  });
  test(`${repo}: blank employee edit preserves the password, while a new short password is rejected locally`,async()=>{
    const h=makeHarness(repo);await h.login();h.el('empEditRow').value='2';h.el('empName').value='TestA';h.el('empPin').value='';
    await h.hooks.saveEmployee();assert.equal(h.requests.find(r=>r.mode==='saveEmployee').pin,'');
    const count=h.requests.filter(r=>r.mode==='saveEmployee').length;h.el('empEditRow').value='2';h.el('empPin').value='short';
    await h.hooks.saveEmployee();assert.equal(h.requests.filter(r=>r.mode==='saveEmployee').length,count);assert.match(h.el('toast').textContent,/8～256/);
  });
  test(`${repo}: new password length is counted as Unicode characters with a maximum of 256`,async()=>{
    const h=makeHarness(repo);await h.login();h.el('empEditRow').value='2';h.el('empName').value='TestA';h.el('empPin').value='😀'.repeat(256);
    await h.hooks.saveEmployee();const saved=h.requests.filter(r=>r.mode==='saveEmployee');assert.equal(saved.length,1);assert.equal(Array.from(saved[0].pin).length,256);
    h.el('empEditRow').value='2';h.el('empPin').value='😀'.repeat(257);await h.hooks.saveEmployee();assert.equal(h.requests.filter(r=>r.mode==='saveEmployee').length,1);assert.match(h.el('toast').textContent,/8～256/);
  });
  test(`${repo}: changing one's own password requires a new login without requesting an admin refresh`,async()=>{
    const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='saveEmployee'?{ok:true,passwordChanged:true,reauthRequired:true}:normal(r)});
    await h.login();h.el('empEditRow').value='2';h.el('empName').value='TestA';h.el('empPin').value='new-test-password';
    await h.hooks.saveEmployee();assert.equal(h.hooks.getState().token,'');assert.equal(h.el('empPin').value,'');assert.match(h.el('loginMsg').textContent,/密碼已更新，請重新登入/);
    assert.equal(h.requests.some(r=>r.mode==='adminDashboard'),false);
  });
  test(`${repo}: self status changes honor the backend reauthentication requirement`,async()=>{
    const h=makeHarness(repo,{transport:(r,normal)=>r.mode==='toggleEmployee'?{ok:true,reauthRequired:true}:normal(r)});
    await h.login();await h.toggleEmployee();assert.equal(h.hooks.getState().token,'');assert.match(h.el('loginMsg').textContent,/請重新登入/);assert.equal(h.requests.some(r=>r.mode==='adminDashboard'),false);
  });
  test(`${repo}: storage changes clear the old view while preserving another tab's new session`,async()=>{
    const h=makeHarness(repo);await h.login();h.storage.setItem('savage_token','test-session-another-tab');h.dispatchStorage();
    assert.equal(h.hooks.getState().token,'');assert.equal(h.el('salaryResult').innerHTML,'');assert.equal(h.el('appView').hidden,true);
    assert.equal(h.storage.getItem('savage_token'),'test-session-another-tab');assert.match(h.el('loginMsg').textContent,/其他分頁已切換登入/);
  });
  test(`${repo}: another tab's identity change does not enqueue a push logout`,async()=>{
    const h=makeHarness(repo);await h.login();const initial=await h.flushPush();assert.deepEqual(initial,[['login','staff_TEST-TestA'],['tags','TestA']]);
    h.storage.setItem('savage_token','test-session-another-tab');h.dispatchStorage();assert.deepEqual(await h.flushPush(),[]);
  });
  test(`${repo}: deferred push identity actions follow the latest login generation`,async()=>{
    const h=makeHarness(repo);await h.login();await h.login('TestB');assert.deepEqual(await h.flushPush(),[['login','staff_TEST-TestB'],['tags','TestB']]);
    await h.hooks.logout();assert.deepEqual(await h.flushPush(),[['logout']]);
  });
  test(`${repo}: password field semantics distinguish old login passwords from new passwords`,()=>{
    const h=makeHarness(repo);
    assert.match(h.html,/<input id="loginPin" type="password" autocomplete="current-password">/);
    assert.match(h.html,/<input id="empPin"[^>]*minlength="8"/);
    assert.match(h.html,/編輯留空保留原密碼/);
  });
}
