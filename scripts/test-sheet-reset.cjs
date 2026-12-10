'use strict';
// Local checks of Apps Script with in-memory Sheets ranges and API responses.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.join(__dirname,'..','sheets');
const v=vm.createContext({console,encodeURIComponent});
for(const f of ['Code.gs','ExpenseSync.gs'])vm.runInContext(fs.readFileSync(path.join(root,f),'utf8'),v);
const clone=o=>JSON.parse(JSON.stringify(o));
const entries=[{key:'ctx.budget.a',b:{category:'Еда',limit:100000}},
               {key:'ctx.budget.b',b:{category:'Проезд',limit:20000}}];
let rows=[['','',false,'Готово'],['Проезд',200,false,'Готово']], marks=new Map(), properties={};
let didRefresh=0,calls=[], removed=[], invalid=false;
const c={prefix:'ctx.',sheet:{getRange:(row,col,nr,nc)=>({
  getValues:()=>[rows[row-2].slice(col-1,col-1+(nc||1))],
  setValue:x=>{rows[row-2][col-1]=x;}, clearContent:()=>{rows[row-2][col-1]='';}
})},p:{getProperties:()=>properties,deleteProperty:k=>{delete properties[k];}}};
function reset(){properties=Object.fromEntries(entries.map(e=>[e.key,JSON.stringify(e.b)]));
marks=new Map(entries.map((e,i)=>[e.key,[{row:i+2,m:{remove:()=>removed.push(e.key)}}]]));
calls=[];didRefresh=0;removed=[];invalid=false;}
v.budgetRows_=()=>rows;v.budgetMarks_=()=>marks;
v.api_=(p,m)=>{calls.push([m,p]);if(invalid)throw Object.assign(Error('conflict'),{httpCode:409});};
const realRefresh=v.refreshReport;v.refreshReport=()=>{didRefresh++;};
const r={getRow:()=>2,getLastRow:()=>2};
reset();assert.equal(v.applyBudgetDeletes_(c,'edit',r,null),1);
assert.deepEqual(removed,[entries[0].key]);assert.equal(rows[0][3],'');assert.equal(didRefresh,1);
assert.equal(calls[0][0],'delete');assert.match(calls[0][1],/expected_limit=100000/);
reset();rows[0]=['',1000,false,'Готово'];assert.equal(v.applyBudgetDeletes_(c,'edit',r,null),0);
reset();rows[0]=['Еда','',false,'Готово'];assert.equal(v.applyBudgetDeletes_(c,'edit',r,null),0);
reset();marks.delete(entries[0].key); rows=[['Проезд',200,false,'Готово']];
assert.equal(v.applyBudgetDeletes_(c,'change',null,null),1);assert.equal(didRefresh,1);
reset();rows=[['','',false,'Готово'],['Еда',1000,false,'Готово']];
assert.equal(v.applyBudgetDeletes_(c,'edit',r,null),0);
reset();rows=[['','',false,'Готово'],['Проезд',200,false,'Готово']];invalid=true;
assert.throws(()=>v.applyBudgetDeletes_(c,'manual',null,null),/conflict/);assert.ok(properties[entries[0].key]);assert.equal(removed.length,0);
reset();assert.equal(v.applyBudgetDeletes_(c,'manual',null,new Map([[entries[0].key,999]])),0);
console.log('[OK] clearing cells, removing a row, partial edit, duplicate name, stale limit and approval amount');
