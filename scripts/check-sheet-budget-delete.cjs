// Run from WSL against the local Gateway. Uses new synthetic accounts only.
// Google Sheets rows and metadata are in memory. HTTP, JWT, PostgreSQL and Redis are real.
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const crypto=require('node:crypto'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const base=new URL(process.argv[2]||'http://127.0.0.1:8088');
if(!['http:','https:'].includes(base.protocol)||!['127.0.0.1','localhost','[::1]','0.0.0.0'].includes(base.hostname))throw Error('Use a loopback Gateway for this test.');
let issued=0,token='',markList=[],rows=[],report=null,posts=0,reqs=[];
const id=()=>crypto.randomUUID(),dict={financeBase:base.origin};
const props={getProperty:k=>dict[k]||null,setProperty:(k,v)=>{dict[k]=v},getProperties:()=>({...dict}),deleteProperty:k=>{delete dict[k]}};
function wire(url,opt={}){
  const args=['--noproxy','*','--max-time','10','-sS','-X',String(opt.method||'get').toUpperCase(),'-w','\n%{http_code}',url];
  for(const [k,v] of Object.entries(opt.headers||{}))args.push('-H',k+': '+v);
  if(opt.payload!==undefined)args.push('-H','Content-Type: application/json','--data-binary','@-');
  const val=execFileSync('curl',args,{input:opt.payload??'',encoding:'utf8'}),i=val.lastIndexOf('\n');
  reqs.push([opt.method||'get',new URL(url).pathname,Number(val.slice(i+1))]);
  return {getContentText:()=>val.slice(0,i),getResponseCode:()=>Number(val.slice(i+1))};
}
function register(){issued++;return JSON.parse(wire(base.origin+'/auth/register',{method:'post',payload:JSON.stringify({email:'budget-sheet-'+id()+'@example.test',password:id()})}).getContentText()).access_token;}
function direct(p,m='get',data,t=token,status=200){const r=wire(base.origin+p,{method:m,headers:{Authorization:'Bearer '+t},payload:data===undefined?undefined:JSON.stringify(data)});assert.equal(r.getResponseCode(),status);return JSON.parse(r.getContentText()||'null');}
const editor={getEmail:()=>'local-test@example.test'};
function range(r,c,h=1,w=1){return {getSheet:()=>sheet,getRow:()=>r,getLastRow:()=>r+h-1,getColumn:()=>c,getLastColumn:()=>c+w-1,getNumRows:()=>h,getNumColumns:()=>w,
 getValues:()=>Array.from({length:h},(_,j)=>Array.from({length:w},(_,k)=>rows[r-2+j]?.[c-1+k]??'')),getValue(){return this.getValues()[0][0]},
 setValue(v){rows[r-2][c-1]=v;return this;},clearContent(){for(let j=0;j<h;j++)for(let k=0;k<w;k++)rows[r-2+j][c-1+k]='';return this;},
 isChecked(){return this.getValue()===true},isBlank(){return this.getValues().flat().every(v=>v==='')},
 addDeveloperMetadata(k,v){const obj={getValue:()=>v,getLocation:()=>({getRow:()=>range(r,1)}),remove(){markList=markList.filter(m=>m!==obj)}};markList.push(obj);}}}
const book={getSheetByName:n=>n==='Бюджеты'?sheet:null,getActiveSheet:()=>sheet,toast:()=>{}};
const sheet={getName:()=>'Бюджеты',getSheetId:()=>17,getMaxColumns:()=>10,getLastRow:()=>rows.length+1,getParent:()=>book,getRange:range,
 createDeveloperMetadataFinder:()=>({withKey:()=>({find:()=>markList.slice()})})};
const lock={waitLock:()=>{},releaseLock:()=>{}};
const ctx=vm.createContext({console,SpreadsheetApp:{getActive:()=>book,flush:()=>{},DeveloperMetadataVisibility:{PROJECT:'PROJECT'}},Session:{getEffectiveUser:()=>editor},
 PropertiesService:{getUserProperties:()=>props},LockService:{getDocumentLock:()=>lock},UrlFetchApp:{fetch:wire},
 Utilities:{base64EncodeWebSafe:x=>Buffer.from(x).toString('base64url'),base64DecodeWebSafe:x=>Buffer.from(x,'base64url'),newBlob:b=>({getDataAsString:()=>Buffer.from(b).toString()}),computeDigest:(_,s)=>crypto.createHash('sha256').update(s).digest(),DigestAlgorithm:{SHA_256:'sha256'},Charset:{UTF_8:'utf8'}}});
for(const f of ['Код.gs','FinanceSheetButtons.gs'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..','sheets-live',f),'utf8'),ctx);
const rp='/api/reports/summary?from=2026-12-01&to=2026-12-31';
ctx.refreshReport=()=>{report=direct(rp);posts++};ctx.daAfterSave_=ctx.refreshReport;
token=register();assert.ok(token);dict.financeToken=token;const other=register();assert.ok(other);
const cat='Еда & кофе',bu={category:cat,limit:12345};
direct('/api/budgets','post',bu,other,201);direct('/api/budgets','post',{category:'Проезд',limit:70000},token,201);
direct('/api/transactions','post',{category:cat,amount:2500,description:'Тест',date:'2026-12-10'},token,201);
const input=()=>{rows=[[cat,123.45,true,'']];ctx.sendRow_(sheet,2,true);assert.equal(rows[0][3],'Готово');assert.equal(markList.length,1);};
const edit=(c,w,user=editor)=>ctx.financeReportEdit({source:book,range:range(2,c,1,w),user});
input();direct('/api/budgets');direct(rp);direct(rp);
rows[0][1]='';edit(2,1);assert.ok(direct('/api/budgets').some(b=>b.category===cat));console.log('OK · очистка только суммы сохраняет бюджет');
rows[0][1]=123.45;rows[0][0]='';rows[0][1]='';edit(1,2);
assert.equal(reqs.filter(([m,p,s])=>m==='delete'&&p==='/api/budgets'&&s===204).length,1);assert.deepEqual(direct('/api/budgets').map(b=>b.category),['Проезд']);assert.equal(rows[0][3],'');assert.equal(markList.length,0);
assert.deepEqual(direct('/api/budgets','get',undefined,other),[bu]);assert.equal(direct('/api/transactions').length,1);assert.equal(report.total,2500);assert.equal(report.items.find(x=>x.category===cat).budget_limit,0);
console.log('OK · очистка A:B → HTTP 204, расход и другие бюджеты сохранены, отчёт сразу без лимита');
input();rows=[];markList=[];ctx.financeNativeChanged({source:book,changeType:'REMOVE_ROW',user:editor});assert.ok(!direct('/api/budgets').some(x=>x.category===cat));console.log('OK · удаление привязанной строки → бюджет удалён');
input();direct('/api/budgets','post',{category:cat,limit:20000},token,201);rows[0][0]='';rows[0][1]='';
assert.throws(()=>edit(1,2),e=>e.httpCode===409);assert.equal(direct('/api/budgets').find(b=>b.category===cat).limit,20000);console.log('OK · изменённый в базе лимит → HTTP 409, запись сохранена');
assert.equal(issued,2);assert.ok(posts>=4);
const buttons={OK:'OK',CANCEL:'CANCEL',YES:'YES',NO:'NO'};let approve=false;
book.getActiveRange=()=>range(2,1);ctx.SpreadsheetApp.getUi=()=>({Button:buttons,ButtonSet:{OK_CANCEL:1,YES_NO:2},prompt:()=>({getSelectedButton:()=>buttons.OK,getResponseText:()=>cat}),alert:()=>approve?buttons.YES:buttons.NO});
ctx.financeRemoveBudgetFromDB();assert.equal(direct('/api/budgets').find(b=>b.category===cat).limit,20000);
approve=true;ctx.financeRemoveBudgetFromDB();assert.ok(!direct('/api/budgets').some(b=>b.category===cat));assert.equal(direct('/api/transactions').length,1);assert.deepEqual(direct('/api/budgets','get',undefined,other),[bu]);
console.log('OK · бюджет, ранее стёртый с листа: отмена сохраняет запись, подтверждение удаляет только её');
const outside=ctx.daBuild_([['2026-11-15','Старая категория','архив',2500]],[],'2026-12-01','2026-12-31');
assert.equal(outside.rows.length,1);assert.equal(outside.rows[0].sum,0);assert.equal(outside.total,0);
console.log('OK · лист отчёта сохраняет категорию траты вне периода и показывает нулевой расход за период');
