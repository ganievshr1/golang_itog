/** Track only confirmed expenses from this sheet and this API account. */
const TX_TAG_ = 'financeTxnRowV1';
function expenseContext_(book, sheet) {
  const p = PropertiesService.getUserProperties();
  const token = p.getProperty('financeToken'), base = p.getProperty('financeBase');
  if (!token || !base) throw Error('Сначала войдите через «Подключение и вход».');
  const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(token.split('.')[1])).getDataAsString('UTF-8'));
  if (!/^\d+$/.test(String(claims.sub))) throw Error('Войдите заново.');
  const digest = s => Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,s,Utilities.Charset.UTF_8)).replace(/=+$/,'');
  const scope = digest(JSON.stringify([book.getId(),sheet.getSheetId(),base,String(claims.sub)]));
  return {book, sheet, p, digest, scope, prefix:'txsync.'+scope+'.'};
}
function txHash_(c,tx) {
  return c.digest(JSON.stringify([String(tx.date),String(tx.category),String(tx.description || ''),String(tx.amount)]));
}
function visibleID_(s) {
  const m = /^Готово\s*[·•]\s*ID\s+([1-9]\d*)\s*$/.exec(String(s)); return m ? m[1] : '';
}
function visibleRows_(c) {
  const n=c.sheet.getLastRow()-1;
  return n>0 ? c.sheet.getRange(2,1,n,6).getValues() : [];
}
function marks_(c) {
  const found={};
  c.sheet.createDeveloperMetadataFinder().withKey(TX_TAG_).find().forEach(m=>{
    const v=String(m.getValue());
    if (!v.startsWith(c.prefix)) return;
    const id=v.slice(c.prefix.length), r=m.getLocation().getRow();
    if (r && r.getSheet().getSheetId()===c.sheet.getSheetId()) (found[id] || (found[id]=[])).push({m,row:r.getRow()});
  });
  return found;
}
function bindExpense_(c,row,tx,marks) {
  const id=String(tx.id);
  if (!/^[1-9]\d*$/.test(id)) throw Error('Некорректный ID расхода');
  const key=c.prefix+id, h=txHash_(c,tx), old=c.p.getProperty(key);
  if (old && old!==h) throw Error('Этот ID ранее относился к другой записи. Сверьте данные.');
  const own=marks[id] || [];
  if (own.length && (own.length!==1 || own[0].row!==row)) throw Error('ID уже привязан в другой строке.');
  if (!own.length) c.sheet.getRange(row,1,1,c.sheet.getMaxColumns()).addDeveloperMetadata(TX_TAG_,key,SpreadsheetApp.DeveloperMetadataVisibility.PROJECT);
  c.p.setProperty(key,h);
}
function withExpenseLock_(fn) {
  const lock=LockService.getDocumentLock();lock.waitLock(20000);
  try {return fn();} finally {lock.releaseLock();}
}
function enableExpenseSync() {
  const book=SpreadsheetApp.getActive(), sheet=book.getSheetByName(SPEND);
  if (!sheet) throw Error('Сначала подготовьте лист «Траты».');
  const c=expenseContext_(book,sheet);
  const count=withExpenseLock_(()=>{
    const remote=new Map(api_('/api/transactions','get').map(t=>[String(t.id),t]));
    const marks=marks_(c), rows=visibleRows_(c), ids=rows.map(r=>visibleID_(r[5]));
    let saved=0,skipped=0;
    rows.forEach((r,i)=>{
      const id=ids[i];if (!id) return;
      const tx=remote.get(id);
      if (!tx || ids.indexOf(id)!==ids.lastIndexOf(id)) {skipped++;return;}
      try {
        if (txHash_(c,tx)!==txHash_(c,{date:date_(r[0]),category:String(r[1]).trim(),description:String(r[2]),amount:kopecks_(r[3])})) {skipped++;return;}
        bindExpense_(c,i+2,tx,marks);saved++;
      } catch(e){skipped++;}
    });
    c.p.setProperty(c.prefix+'enabled','1');
    return [saved,skipped];
  });
  const handlers={financeEdit:'edit',financeRowsChanged:'change'};
  for (const [fn,type] of Object.entries(handlers)) {
    const active=ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===fn && t.getTriggerSourceId()===book.getId());
    if (!active.length) {
      const t=ScriptApp.newTrigger(fn).forSpreadsheet(book);
      (type==='edit'?t.onEdit():t.onChange()).create();
    }
  }
  const budgetsBound=enableBudgetSync_(book);
  SpreadsheetApp.getUi().alert('Бюджетов привязано: '+budgetsBound+'. Синхронизация подключена. Привязано строк: '+count[0]+'. Пропущено: '+count[1]+'.');
}
function trackNewExpense_(sheet,row,tx) {
  const c=expenseContext_(sheet.getParent(),sheet);
  if(c.p.getProperty(c.prefix+'enabled')) bindExpense_(c,row,tx,marks_(c));
}
function myFinanceEdit_(e) {
  const mine=String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const editor=String(e.user && e.user.getEmail() || Session.getActiveUser().getEmail() || '').toLowerCase();
  return !!editor && editor===mine;
}
// A partial edit, a missing sheet, a changed status, and a duplicate ID never authorize a deletion.
function candidates_(c, mode, range) {
  const values=visibleRows_(c), rows=marks_(c), props=c.p.getProperties(), out=[];
  const visible=new Map();
  values.forEach((v,i)=>{const id=visibleID_(v[5]);if(id){if(!visible.has(id)) visible.set(id,[]);visible.get(id).push(i+2);}});
  for(const key of Object.keys(props)) {
    if(!key.startsWith(c.prefix))continue;
    const id=key.slice(c.prefix.length);
    if(!/^[1-9]\d*$/.test(id))continue;
    const loc=rows[id]||[], shown=visible.get(id)||[];
    if(loc.length>1)continue;
    if(!loc.length) {
      if(mode!=='edit' && !shown.length) out.push({id,key,hash:props[key],row:0});
      continue;
    }
    const row=loc[0].row, v=values[row-2]||['','','','','',''];
    if(mode==='change' || (mode==='edit' && (row<range.getRow() || row>range.getLastRow())))continue;
    if(v.slice(0,4).some(s=>s!=='' && s!==null) || (String(v[5])!=='' && visibleID_(v[5])!==id))continue;
    if(shown.some(r=>r!==row))continue;
    out.push({id,key,hash:props[key],row,m:loc[0].m});
  }
  return out;
}
function runExpenseSync_(c,mode,range,approved) {
  let list=candidates_(c,mode,range);
  if (approved) list=list.filter(x=>approved.has(x.id));
  if(!list.length)return 0;
  const remote=new Map(api_('/api/transactions','get').map(t=>[String(t.id),t]));
  let done=0;
  for(const x of list) {
    const tx=remote.get(x.id);
    if(tx && txHash_(c,tx)!==x.hash) throw Error('Расход ID '+x.id+' отличается от привязанного. Удаление остановлено.');
    if(tx) {
      try {api_('/api/transactions/'+x.id,'delete');}
      catch(e) {if(e.httpCode!==404 || api_('/api/transactions','get').some(t=>String(t.id)===x.id))throw e;}
    }
    if(x.row){
      // A person can edit the sheet during a network request. Preserve any newly typed row.
      const cells=c.sheet.getRange(x.row,1,1,6).getValues()[0];
      if(cells.slice(0,4).every(s=>s==='') && (visibleID_(cells[5])===x.id || cells[5]==='')){
        c.sheet.getRange(x.row,5).setValue(false);c.sheet.getRange(x.row,6).clearContent();
      }
      x.m.remove();
    }
    c.p.deleteProperty(x.key);done++;
  }
  return done;
}
function expenseEvent_(e,mode) {
  const b=e.source,s=b.getSheetByName(SPEND);if(!s)return;
  if(mode==='edit' && (e.range.getSheet().getSheetId()!==s.getSheetId() || e.range.getColumn()>4 || e.range.getLastRow()<2))return;
  if(!myFinanceEdit_(e)) {
    b.toast('Если вы удалили трату, откройте «Сверить удаления трат».');return;
  }
  try {
    const c=expenseContext_(b,s);if(!c.p.getProperty(c.prefix+'enabled'))return;
    const done=withExpenseLock_(()=>runExpenseSync_(c,mode,e.range));
    if(done) {refreshReport();b.toast('Удалено трат: '+done+'. Отчёт обновлён.');}
  } catch(e) {
    b.toast('Сверьте удаления через меню после восстановления связи или входа. '+e.message);throw e;
  }
}
function financeRowsChanged(e) {
  if(e.changeType==='REMOVE_ROW'){
    try { expenseEvent_(e,'change'); } finally { budgetEvent_(e,'change'); }
  }
}
function reviewExpenseDeletes() {
  const b=SpreadsheetApp.getActive(),s=b.getSheetByName(SPEND);if(!s)throw Error('Нет листа «Траты».');
  const c=expenseContext_(b,s);
  if(!c.p.getProperty(c.prefix+'enabled'))throw Error('Сначала подключите синхронизацию трат.');
  const list=candidates_(c,'manual'); const ui=SpreadsheetApp.getUi();
  if(!list.length){refreshReport();ui.alert('Нет ожидающих удалений. Отчёт обновлён.');return;}
  if(ui.alert('Удалить из базы?', 'ID: '+list.map(x=>x.id).join(', ')+'. Операция необратима.',ui.ButtonSet.YES_NO)!==ui.Button.YES)return;
  const n=withExpenseLock_(()=>runExpenseSync_(c,'manual',null,new Set(list.map(x=>x.id))));
  refreshReport();b.toast('Удалено трат: '+n+'.');
}

// Scope budget bindings to one user, Gateway, spreadsheet and tab.
const BUDGET_TAG_='financeBudgetRowV1';
function budgetRows_(sheet) {
  const count=sheet.getLastRow()-1;
  return count>0 ? sheet.getRange(2,1,count,4).getValues() : [];
}
function budgetMarks_(c) {
  const result=new Map();
  c.sheet.createDeveloperMetadataFinder().withKey(BUDGET_TAG_).find().forEach(m=>{
    const key=String(m.getValue()), loc=m.getLocation().getRow();
    if(!key.startsWith(c.prefix+'budget.') || !loc || loc.getSheet().getSheetId()!==c.sheet.getSheetId())return;
    if(!result.has(key))result.set(key,[]);
    result.get(key).push({row:loc.getRow(),m});
  });
  return result;
}
function budgetSheetKey_(c,b){return c.prefix+'budget.'+c.digest(b.category);}
function bindBudget_(c,row,b) {
  const key=budgetSheetKey_(c,b), marks=budgetMarks_(c).get(key)||[];
  // A later successful upsert is authoritative for this category.
  if(!marks.some(x=>x.row===row))c.sheet.getRange(row,1,1,c.sheet.getMaxColumns()).addDeveloperMetadata(
    BUDGET_TAG_,key,SpreadsheetApp.DeveloperMetadataVisibility.PROJECT);
  marks.filter(x=>x.row!==row).forEach(x=>x.m.remove());
  c.p.setProperty(key,JSON.stringify({category:b.category,limit:b.limit}));
}
function enableBudgetSync_(book) {
  const sheet=book.getSheetByName(BUDGET);if(!sheet)return 0;
  const c=expenseContext_(book,sheet);
  return withExpenseLock_(()=>{
    const remote=new Map(api_('/api/budgets','get').map(b=>[b.category,b]));
    const rows=budgetRows_(sheet),counts=new Map();
    rows.forEach(v=>{const name=String(v[0]).trim();counts.set(name,(counts.get(name)||0)+1);});
    let n=0;
    rows.forEach((v,i)=>{
      const name=String(v[0]).trim(),b=remote.get(name);
      if(!b || counts.get(name)!==1 || String(v[3])!=='Готово')return;
      let limit; try{limit=kopecks_(v[1]);}catch(_){return;}
      if(limit===b.limit){bindBudget_(c,i+2,b);n++;}
    });
    c.p.setProperty(c.prefix+'enabled','1');return n;
  });
}
function trackNewBudget_(sheet,row,b){
  const c=expenseContext_(sheet.getParent(),sheet);
  if(c.p.getProperty(c.prefix+'enabled'))bindBudget_(c,row,b);
}
// Only a tracked row removed in full or both input cells cleared signal deletion.
function budgetCandidates_(c,mode,range) {
  const rows=budgetRows_(c.sheet),marks=budgetMarks_(c),props=c.p.getProperties(),list=[];
  const names=new Set(rows.map(v=>String(v[0]).trim()).filter(Boolean));
  for (const [key,value] of Object.entries(props)){
    if(!key.startsWith(c.prefix+'budget.'))continue;
    const b=JSON.parse(value), m=marks.get(key)||[];
    if(names.has(b.category)||m.length>1)continue;
    if(!m.length){if(mode!=='edit')list.push({key,b,row:0});continue;}
    const row=m[0].row,v=rows[row-2]||['','','',''];
    if(mode==='change'||(mode==='edit'&&(row<range.getRow()||row>range.getLastRow())))continue;
    if(v[0]!==''||v[1]!==''||(v[3]!==''&&v[3]!=='Готово'))continue;
    list.push({key,b,row,m:m[0].m});
  }
  return list;
}
function dropBudget_(b) {
  const path='/api/budgets?category='+encodeURIComponent(b.category)+'&expected_limit='+encodeURIComponent(b.limit);
  try{api_(path,'delete');}catch(e){if(e.httpCode!==404 || api_('/api/budgets','get').some(x=>x.category===b.category))throw e;}
}
function applyBudgetDeletes_(c,mode,range,approved) {
  const list=budgetCandidates_(c,mode,range);
  let done=0;
  try{
    for(const x of list){
      if(approved && approved.get(x.key)!==x.b.limit)continue;
      dropBudget_(x.b);done++;
      if(x.row){
        const v=c.sheet.getRange(x.row,1,1,4).getValues()[0];
        if(v[0]==='' && v[1]==='' && (v[3]===''||v[3]==='Готово')){
          c.sheet.getRange(x.row,3).setValue(false);c.sheet.getRange(x.row,4).clearContent();
        }
        x.m.remove();
      }
      c.p.deleteProperty(x.key);
    }
  } finally {if(done) refreshReport();}
  return done;
}
function budgetEvent_(e,mode) {
  const book=e.source,s=book.getSheetByName(BUDGET);if(!s)return;
  if(mode==='edit' && e.range.getSheet().getSheetId()!==s.getSheetId())return;
  if(!myFinanceEdit_(e)){book.toast('Для удалённого бюджета используйте «Сверить удаления бюджетов».');return;}
  if(!PropertiesService.getUserProperties().getProperty('financeToken'))return;
  const c=expenseContext_(book,s);
  if(!c.p.getProperty(c.prefix+'enabled'))return;
  try{withExpenseLock_(()=>applyBudgetDeletes_(c,mode,e.range,null));}
  catch(error){book.toast('Бюджеты: '+error.message+' Используйте сверку после проверки.');throw error;}
}
function reviewBudgetDeletes(){
  const book=SpreadsheetApp.getActive(),sheet=book.getSheetByName(BUDGET),ui=SpreadsheetApp.getUi();
  if(!sheet)throw Error('Нет листа «Бюджеты».');
  const c=expenseContext_(book,sheet),list=budgetCandidates_(c,'manual',null);
  if(!list.length){refreshReport();ui.alert('Связанных удалений нет. Если бюджет стёрт до подключения, используйте «Удалить сохранённый бюджет…».');return;}
  const text=list.map(x=>x.b.category+' — '+(x.b.limit/100)+' ₽').join('\n');
  if(ui.alert('Удалить эти бюджеты?',text,ui.ButtonSet.YES_NO)!==ui.Button.YES)return;
  withExpenseLock_(()=>{
    if(expenseContext_(book,sheet).scope!==c.scope)throw Error('Аккаунт изменился. Откройте сверку снова.');
    return applyBudgetDeletes_(c,'manual',null,new Map(list.map(x=>[x.key,x.b.limit])));
  });
}
// Explicit recovery for a record erased before tracking was installed.
function deleteStoredBudget(){
  const book=SpreadsheetApp.getActive(),sheet=book.getSheetByName(BUDGET),ui=SpreadsheetApp.getUi();
  if(!sheet)throw Error('Нет листа «Бюджеты».');
  const c=expenseContext_(book,sheet);
  const local=new Set(budgetRows_(sheet).map(v=>String(v[0]).trim()));
  const choices=api_('/api/budgets','get').filter(b=>!local.has(b.category));
  if(!choices.length){refreshReport();ui.alert('Сохранённых бюджетов, отсутствующих на листе, нет.');return;}
  const answer=ui.prompt('Удалить сохранённый бюджет','Введите одну категорию из списка:\n'+choices.map(b=>b.category+' — '+(b.limit/100)+' ₽').join('\n'),ui.ButtonSet.OK_CANCEL);
  if(answer.getSelectedButton()!==ui.Button.OK)return;
  const name=answer.getResponseText().trim(), b=choices.find(x=>x.category===name);
  if(!b)throw Error('Выберите категорию из показанного списка.');
  if(ui.alert('Удалить бюджет «'+name+'»?', 'Лимит '+(b.limit/100)+' ₽ будет удалён. Расходы сохранятся.',ui.ButtonSet.YES_NO)!==ui.Button.YES)return;
  withExpenseLock_(()=>{
    const current=expenseContext_(book,sheet);
    if(current.scope!==c.scope || budgetRows_(sheet).some(v=>String(v[0]).trim()===name))throw Error('Таблица или аккаунт изменились. Откройте список заново.');
    dropBudget_(b);
    const key=budgetSheetKey_(c,b);
    (budgetMarks_(c).get(key)||[]).forEach(x=>x.m.remove());
    c.p.deleteProperty(key);refreshReport();
  });
}
