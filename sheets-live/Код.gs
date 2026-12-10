/** @OnlyCurrentDoc */
const SPEND = 'Траты';
const BUDGET = 'Бюджеты';
const REPORT = 'Отчёт';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Личные финансы')
    .addItem('Подготовить листы', 'setupSheets')
    .addItem('Заполнить пустые листы примером', 'fillExample')
    .addItem('Подключение и вход', 'showLogin')
    .addItem('Проверить Gateway', 'checkGateway')
    .addItem('Включить отправку по флажку', 'enableAutoSend')
    .addItem('Отправить выбранную строку', 'sendActiveRow')
    .addItem('Удалить выбранные траты…', 'financeDeleteButton')
    .addItem('Удалить бюджет из базы…', 'financeRemoveBudgetFromDB')
    .addItem('Связать сохранённые бюджеты', 'financeBindSavedBudgets')
    .addItem('Связать сохранённые траты', 'enableExpenseSync')
    .addItem('Сверить удаления трат', 'reviewExpenseDeletes')
    .addItem('Обновить список трат из базы', 'financeNativeRefresh')
    .addItem('Импорт CSV из файла…', 'financeShowCsv')
    .addItem('Обработать импорт CSV на листе', 'financeNativeImport')
    .addItem('Обновить отчёт', 'refreshReport')
    .addItem('Сбросить отчёт', 'financeResetReport')
    .addItem('Выйти', 'signOut').addToUi();
}
function sheet_(name) {
  const book = SpreadsheetApp.getActive();
  return book.getSheetByName(name) || book.insertSheet(name);
}
function header_(s, row, labels) {
  const range = s.getRange(row, 1, 1, labels.length);
  range.setValues([labels]).setBackground('#164e55').setFontColor('white').setFontWeight('bold');
  s.setFrozenRows(row);
  s.setColumnWidths(1, labels.length, 145);
}
function setupSheets() {
  const t = sheet_(SPEND), b = sheet_(BUDGET), r = sheet_(REPORT);
  header_(t, 1, ['\uFEFFДата','Категория','Описание','Сумма, ₽','Отправить','Результат']);
  header_(b, 1, ['\uFEFFКатегория','Лимит, ₽','Отправить','Результат']);
  const check = SpreadsheetApp.newDataValidation().requireCheckbox().build();
  t.getRange('E2:E').setDataValidation(check);
  b.getRange('C2:C').setDataValidation(check);
  t.getRange('A2:A').setNumberFormat('yyyy-mm-dd');
  t.getRange('D2:D').setNumberFormat('0.00'); b.getRange('B2:B').setNumberFormat('0.00');
  t.setColumnWidth(6,310); b.setColumnWidth(4,310);
  r.getRange('A1:B1').setValues([['\uFEFFС даты','По дату']]);
  if (r.getRange('A2').isBlank()) {
    r.getRange('A2:B2').setNumberFormat('@').setValues([['2026-12-01','2026-12-31']]);
  }
  if(r.getParent().getSheetByName('_Данные отчёта'))return;
  r.getRange('A4').setValue('Всего, ₽'); r.getRange('B4').setNumberFormat('0.00');
  header_(r, 6, ['Категория','Траты, ₽','Лимит, ₽','Выполнено']);
}
function showLogin() {
  SpreadsheetApp.getUi().showSidebar(HtmlService.createHtmlOutputFromFile('Login').setTitle('Подключение к Gateway'));
}
function signOut() {
  PropertiesService.getUserProperties().deleteProperty('financeToken');
  SpreadsheetApp.getActive().toast('Вы вышли');
}
function connectAccount(url,email,password,register) {
  const base = String(url).trim().replace(/\/+$/, '');
  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base)) throw Error('Введите публичный HTTPS-адрес без пути');
  const obj = request_(base, register ? '/auth/register' : '/auth/login', 'post', {email:email.trim(),password}, '');
  PropertiesService.getUserProperties().setProperties({financeBase:base, financeToken:obj.access_token});
  try{refreshReport();}catch(e){SpreadsheetApp.getActive().toast('Вы вошли. Обновите отчёт после восстановления связи.');}
  return 'Вход выполнен';
}
function request_(base,path,method,payload,token) {
  const opts = {method, muteHttpExceptions:true, followRedirects:false,
                headers: token ? {Authorization:'Bearer '+token} : {}};
  if (payload !== undefined) { opts.contentType='application/json'; opts.payload=JSON.stringify(payload); }
  const resp=UrlFetchApp.fetch(base+path,opts), code=resp.getResponseCode();
  if(method.toLowerCase()==='delete' && code===204)return null;
  let obj;
  try { obj=JSON.parse(resp.getContentText()); } catch (_) { throw Error('Gateway вернул HTTP '+code+' без JSON'); }
  if (code<200||code>=300) {
    const err=Error('HTTP '+code+': '+(obj.error||'ошибка Gateway')); err.httpCode=code; throw err;
  }
  return obj;
}
function api_(path,method,payload) {
  const p=PropertiesService.getUserProperties(), token=p.getProperty('financeToken');
  if (!token) throw Error('Откройте меню «Подключение и вход»');
  return request_(p.getProperty('financeBase'),path,method,payload,token);
}
function date_(value) {
  if (value instanceof Date) return Utilities.formatDate(value,SpreadsheetApp.getActive().getSpreadsheetTimeZone(),'yyyy-MM-dd');
  const s=String(value).trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw Error('Введите дату ГГГГ-ММ-ДД');
  return s;
}
function kopecks_(value) {
  const fail=()=>{throw Error('Введите положительную сумму в рублях, например 250,50');};
  if(typeof value==='number'){
    const k=Math.round(value*100);
    if(!Number.isSafeInteger(k)||k<=0||Math.abs(value*100-k)>0.00001)fail();
    return k;
  }
  const raw=String(value==null?'':value).trim();
  if(!/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[.,]\d{1,2})?$/.test(raw))fail();
  const parts=raw.replace(/[ \u00a0\u202f]/g,'').split(/[.,]/);
  const k=Number(parts[0]+((parts[1]||'')+'00').slice(0,2));
  if(!Number.isSafeInteger(k)||k<=0)fail();
  return k;
}
function sendActiveRow() {
  const r=SpreadsheetApp.getActiveRange();
  sendRow_(r.getSheet(),r.getRow());
}
function enableAutoSend() {
  const book=SpreadsheetApp.getActive();
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='financeEdit').forEach(t=>ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('financeEdit').forSpreadsheet(book).onEdit().create();
  book.toast('Отметьте «Отправить» в вашей личной копии');
}
function financeEdit(e) {
  if(!e||!e.range)return;
  const r=e.range,s=r.getSheet(),name=s.getName();
  if((name!==SPEND&&name!==BUDGET)||r.getRow()<2||r.getNumRows()!==1)return;
  const row=r.getRow(),check=name===SPEND?5:3;
  if(r.getNumColumns()!==1||r.getColumn()!==check||e.value!=='TRUE')return;
  const owner=Session.getEffectiveUser().getEmail(),editor=e.user&&e.user.getEmail();
  if(!editor||editor!==owner){const result=s.getRange(row,check+1);if(!/^(Готово|Проверить|Отправляется)/.test(String(result.getValue()))){s.getRange(row,check).setValue(false);result.setValue('Используйте меню «Отправить выбранную строку»');}return;}
  sendRow_(s,row,true);
}
function financeDraftPayload_(v,expense,row){
  function read(label,cell,fn){try{return fn();}catch(e){throw Error(label+row+' — '+cell+'. '+e.message);}}
  const cat=String(v[expense?1:0]||'').trim();
  if(!cat)throw Error((expense?'B':'A')+row+' — заполните категорию');
  if(!expense)return {category:cat,limit:read('B','лимит',()=>kopecks_(v[1]))};
  return {date:read('A','дата',()=>date_(v[0])),category:cat,description:String(v[2]||''),amount:read('D','сумма',()=>kopecks_(v[3]))};
}
function financeSubmitDraft_(o){
  if(/^(Готово|Отправляется|Проверить)/.test(o.status()))return;
  let body;
  try{body=financeDraftPayload_(o.values(),o.expense,o.row);if(!o.signedIn())throw Error('Сначала войдите через «Личные финансы → Подключение и вход»');}
  catch(e){o.result('Ошибка: '+e.message);o.uncheck();return;}
  o.result('Отправляется');o.flush();
  let result;
  try{result=o.post(body);}
  catch(e){const definite=e.httpCode>=400&&e.httpCode<500&&e.httpCode!==408;
    o.result((definite?'Ошибка: ':'Проверить по API: ')+e.message);o.uncheck();return;}
  if(o.expense&&!(result&&/^[1-9]\d*$/.test(String(result.id)))){o.result('Проверить по API: Gateway ответил без ID. Не отправляйте повторно.');o.uncheck();return;}
  o.result(o.expense?'Готово · ID '+result.id:'Готово');
  if(o.expense)o.remember(result.id);
  o.uncheck();
}
function sendRow_(sheet,row,fromCheckbox) {
  const name=sheet.getName(),expense=name===SPEND;
  if(row<2||(!expense&&name!==BUDGET))throw Error('Выберите строку ввода');
  const col=expense?6:4,cell=sheet.getRange(row,col),flag=sheet.getRange(row,col-1);
  let posted=false;
  const lock=LockService.getDocumentLock();lock.waitLock(10000);
  try{if(fromCheckbox&&flag.isChecked()!==true)return;
    financeSubmitDraft_({row:row,expense:expense,status:()=>String(cell.getValue()),values:()=>sheet.getRange(row,1,1,col-1).getValues()[0],
      signedIn:()=>!!PropertiesService.getUserProperties().getProperty('financeToken'),result:v=>cell.setValue(v),uncheck:()=>flag.setValue(false),
      flush:()=>SpreadsheetApp.flush(),post:body=>{const out=api_(expense?'/api/transactions':'/api/budgets','post',body);posted=true;
        if(expense)try{trackNewExpense_(sheet,row,out);}catch(e){sheet.getParent().toast('Расход сохранён. Для удаления используйте меню.');}
        if(!expense)try{bdRemember_(bdContext_(sheet.getParent()),row,out);}catch(e){sheet.getParent().toast('Бюджет записан. Для удаления используйте меню «Удалить бюджет из базы…».');}
        return out;},
      remember:id=>{try{batchRemember_(cell,id);}catch(e){sheet.getParent().toast('Расход сохранён. Для удаления используйте кнопку.');}}});
  }finally{lock.releaseLock();}
  if(posted)daAfterSave_();
}
function financeTestReusableRow(){
  let flag=true,status='',created=0,id,allow=true,networkErr=false,values=['2026-12-09','Демо','Пример',''];
  const io={row:4,expense:true,status:()=>status,values:()=>values,signedIn:()=>allow,result:x=>status=x,uncheck:()=>flag=false,
    flush:()=>{},post:p=>{created++;if(networkErr)throw Error('таймаут');if(p.amount!==125050)throw Error('Сумма расходится');return {id:123};},remember:x=>id=x};
  const ok=(x,m)=>{if(!x)throw Error(m);};
  financeSubmitDraft_(io);ok(status.includes('D4')&&!flag&&created===0,'Пустая сумма');
  flag=true;values[3]='1 250,50';financeSubmitDraft_(io);ok(status==='Готово · ID 123'&&!flag&&id===123&&created===1,'Повторный ввод');
  financeSubmitDraft_(io);ok(created===1,'Повторное нажатие');
  status='';flag=true;networkErr=true;financeSubmitDraft_(io);financeSubmitDraft_(io);ok(status.startsWith('Проверить по API')&&!flag&&created===2,'Неопределённый ответ');
  console.log('PASS: пустая сумма, повторный ввод, защита от дубля и таймаута; без запросов к базе.');
}
function financeRepairIncompleteDrafts(){
  const s=SpreadsheetApp.getActive().getSheetByName(SPEND),lock=LockService.getDocumentLock();let count=0;
  lock.waitLock(10000);
  try{const last=s.getLastRow();if(last>=2){const data=s.getRange(2,1,last-1,6).getValues();
    data.forEach((v,i)=>{if(v[4]!==true||v[5]!=='')return;const row=i+2,live=s.getRange(row,1,1,6).getValues()[0];
      if(live[4]!==true||live[5]!=='')return;
      try{financeDraftPayload_(live,true,row);}catch(e){s.getRange(row,6).setValue('Ошибка: '+e.message);s.getRange(row,5).setValue(false);count++;}
    });}}
  finally{lock.releaseLock();}
  console.log('Обновлено неполных черновиков: '+count+'. Запросов к API: 0.');
}
function fillExample() {
  setupSheets();
  const t=sheet_(SPEND), b=sheet_(BUDGET);
  if (!t.getRange('A2:D3').isBlank() || !b.getRange('A2:B2').isBlank()) {
    SpreadsheetApp.getActive().toast('В первых строках уже есть данные'); return;
  }
  t.getRange('A2:D3').setValues([['2026-12-01','Еда','Обед',250],['2026-12-02','Еда','Завтрак',125.5]]);
  b.getRange('A2:B2').setValues([['Еда',1000]]);
}

// Отчёт по сохранённым расходам. Денежная арифметика — целые копейки.
const DA_TAB='_Данные отчёта';
const DA_TITLES=['Расходы по категориям','Траты за период, лимит и доступный остаток','На что потрачено внутри категории'];
function daText_(v){const s=String(v==null?'':v);return /^\s*[=+@'-]/.test(s)?"'"+s:s;}
function daMoney_(k){return (k/100).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';}
function daRows_(s,n){if(n>s.getMaxRows())s.insertRowsAfter(s.getMaxRows(),n-s.getMaxRows());}
function daBuild_(tx,bu,from,to){
  const cats=new Map(),get=c=>{if(!cats.has(c))cats.set(c,{c:c,all:0,sum:0,n:0,limit:null,detail:new Map()});return cats.get(c);};
  bu.forEach(b=>{get(b[0]).limit=b[1];});
  tx.forEach(t=>{const [d,c,description,k]=t;if(!Number.isSafeInteger(k))throw Error('Некорректная сумма в ответе Gateway');const a=get(c);a.all+=k;if(d<from||d>to)return;
    a.sum+=k;a.n++;const label=String(description||'').normalize('NFC').trim().replace(/\s+/g,' ')||'Без описания',key=label.toLocaleLowerCase('ru');const it=a.detail.get(key)||{label:label,sum:0,n:0};it.sum+=k;it.n++;a.detail.set(key,it);});
  const rows=Array.from(cats.values()).sort((a,b)=>b.sum-a.sum||a.c.localeCompare(b.c,'ru'));
  return {rows:rows,total:rows.reduce((v,a)=>v+a.sum,0),limit:rows.reduce((v,a)=>v+(a.limit||0),0),left:rows.reduce((v,a)=>v+(a.limit===null?0:a.limit-a.all),0)};
}
function daDetails_(a){return a?Array.from(a.detail.values()).sort((x,y)=>y.sum-x.sum||x.label.localeCompare(y.label,'ru')):[];}
function daTop_(a,n){if(a.length<=n)return a;return a.slice(0,n).concat([['Остальные ('+(a.length-n)+')',a.slice(n).reduce((v,x)=>v+x[1],0)]]);}
function daDates_(s){const a=s.getRange('A2:B2').getValues()[0].map(date_);if(a[0]>a[1])throw Error('Начало периода позже окончания');return a;}
function daHeader_(r){r.setBackground('#174e56').setFontColor('white').setFontWeight('bold').setWrap(true);}
function daInit_(book,s){let h=book.getSheetByName(DA_TAB);if(h)return h;h=book.insertSheet(DA_TAB);h.hideSheet();s.setHiddenGridlines(true);
  [157,109,142,146,153,100,20,36,170,102,100,90,90].forEach((w,i)=>s.setColumnWidth(i+1,w));s.setFrozenRows(6);s.setRowHeights(1,6,25);s.setRowHeight(6,39);
  s.getRange('D1').setValue('Детализация');s.getRange('C2').setValue('Категория →');s.getRange('D2').setBackground('#daf2ed').setFontWeight('bold');
  s.getRange('A3:F3').merge().setFontSize(9).setFontColor('#405966').setBackground('#eff6f5');s.getRange('A5:F5').merge().setValue('Щёлкните категорию в столбце A или выберите её в D2. Описания появятся под категориями.').setFontSize(9).setFontColor('#405966');
  s.getRange('H1:L1').merge().setValue('Вид диаграмм').setBackground('#174e56').setFontColor('white').setFontWeight('bold');
  s.getRange('H2:H5').insertCheckboxes().setValues([[true],[true],[true],[false]]);s.getRange('I2:I5').setValues([['Расходы по категориям'],['Сравнение с лимитами'],['Описания категории'],['Все описания на графике (иначе топ-5)']]);s.getRange('H2:H5').setBackground('#e4f3ef');
  s.getRange('A4:F4').setValues([['Всего за период',0,'Сумма лимитов',0,'Доступно по лимитам',0]]).setFontWeight('bold').setBackground('#e4f3ef');s.getRangeList(['B4','D4','F4']).setNumberFormat('#,##0.00');
  s.getRange('A6:F6').setValues([['Категория ↓','Траты, ₽','Лимит, ₽','% за период','Остаток, ₽','Операций']]);daHeader_(s.getRange('A6:F6'));s.getRange('E6').setNote('Установленный лимит минус расходы категории за всё время, как при проверке новой траты в Ledger. Отрицательный остаток означает перерасход.');return h;
}
function daPutCache_(h,tx,bu,scope,source){const n=Math.max(tx.length,bu.length,1);daRows_(h,n+1);const old=Math.max(Number(h.getRange('N1').getValue())||0,Number(h.getRange('O1').getValue())||0);if(old>n)h.getRange(n+2,12,old-n,2).clearContent();h.getRange(2,12,n,2).setValues(Array.from({length:n},(_,i)=>[i<tx.length?JSON.stringify(tx[i]):'',i<bu.length?JSON.stringify(bu[i]):'']));h.getRange('L1:Q1').setValues([[scope||'-',new Date().toISOString(),tx.length,bu.length,source,'v1']]);}
function daReadCache_(h){const m=h.getRange('L1:Q1').getValues()[0];if(m[5]!=='v1')throw Error('Сначала обновите отчёт');const nt=Number(m[2]),nb=Number(m[3]),v=h.getRange(2,12,Math.max(1,nt,nb),2).getValues();return {tx:v.slice(0,nt).map(x=>JSON.parse(x[0])),bu:v.slice(0,nb).map(x=>JSON.parse(x[1])),stamp:m[1],source:m[4]};}
function daWrite_(s,row,col,data){s.getRange(row,col,data.length,data[0].length).setValues(data);}
function daChart_(s,h,idx,on,pos,range){const title=DA_TITLES[idx],old=s.getCharts().find(c=>c.getOptions().get('title')===title);if(!on){if(old)s.removeChart(old);return;}
  let b=old?old.modify().clearRanges():s.newChart();b=b.setChartType([Charts.ChartType.PIE,Charts.ChartType.COLUMN,Charts.ChartType.BAR][idx]).addRange(h.getRange(range)).setNumHeaders(1).setPosition(7+pos*15,8,0,0).setOption('width',540).setOption('height',275).setOption('title',title).setOption('titleTextStyle',{fontSize:15,color:'#183d46'}).setOption('fontName','Arial').setOption('backgroundColor','#ffffff');
  if(idx===0)b.setOption('pieHole',0.48).setOption('legend',{position:'right'}).setOption('colors',['#146e70','#499397','#e7a54a','#587ea6','#965b71','#83a77b','#7a729e','#bdc8c8']);
  if(idx===1)b.setOption('legend',{position:'bottom',textStyle:{fontSize:10}}).setOption('colors',['#197677','#6489b0','#d3a059']).setOption('vAxis',{format:'short',title:'Рубли'});
  if(idx===2)b.setOption('legend',{position:'none'}).setOption('colors',['#247f7d']).setOption('hAxis',{format:'short',title:'Рубли'}).setOption('vAxis',{direction:-1,textStyle:{fontSize:11}}).setOption('chartArea',{left:145,top:45,width:'65%',height:'65%'});
  if(old)s.updateChart(b.build());else s.insertChart(b.build());
}
function daPaint_(s,h,cache,dates){const [from,to]=dates||daDates_(s),m=daBuild_(cache.tx,cache.bu,from,to),rows=m.rows,prev=String(s.getRange('D2').getValue()),names=rows.map(a=>a.c);
  const a=rows.find(x=>x.c===prev)||rows.slice().sort((x,y)=>y.detail.size-x.detail.size||y.sum-x.sum)[0],sel=a?a.c:'',detail=daDetails_(a),wide=s.getRange('H5').isChecked()===true;
  const end=11+rows.length+detail.length,old=Number(h.getRange('S1').getValue())||Math.max(7,s.getLastRow());daRows_(s,Math.max(64,end));const clearN=Math.max(end,old)-6;s.getRange(7,1,clearN,6).clearContent().clearNote().setBackground(null).setFontColor('#203941').setFontWeight('normal');
  const dr=s.getRange('D2');dr.clearDataValidations();if(names.length)dr.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInRange(s.getRange(7,1,names.length,1),true).setAllowInvalid(false).build());
  if(rows.length){daWrite_(s,7,1,rows.map(x=>[daText_(x.c),x.sum/100,(x.limit||0)/100,x.limit?x.sum/x.limit:'',x.limit===null?'—':(x.limit-x.all)/100,x.n]));s.getRange(7,1,rows.length,1).setFontColor('#076c74').setFontWeight('bold').setNotes(rows.map(x=>{const d=daDetails_(x);return [d.length?d.slice(0,8).map(y=>y.label+' — '+daMoney_(y.sum)+' · '+y.n+' оп.').join('\n')+(d.length>8?'\nЕщё '+(d.length-8)+' — в детализации':''):'Нет трат за период'];}));s.getRange(7,2,rows.length,2).setNumberFormat('#,##0.00');s.getRange(7,4,rows.length,1).setNumberFormat('0.00%');s.getRange(7,5,rows.length,1).setNumberFormat('#,##0.00;[Red]-#,##0.00;0.00');s.getRange(7,6,rows.length,1).setNumberFormat('0');}else{s.getRange('A7').setValue('Нет категорий за период');}
  if(sel)dr.setValue(daText_(sel));else dr.clearContent();s.getRange('B4').setValue(m.total/100);s.getRange('D4').setValue(m.limit/100);s.getRange('F4').setValue(m.left/100);
  const p=9+rows.length;s.getRange(p,1).setValue('Детализация').setFontWeight('bold');s.getRange(p,2).setValue(daText_(sel));s.getRange(p+1,1,1,4).setValues([['Описание','Сумма, ₽','Операций','Доля категории']]);daHeader_(s.getRange(p+1,1,1,4));
  if(detail.length){daWrite_(s,p+2,1,detail.map(d=>[daText_(d.label),d.sum/100,d.n,d.sum/a.sum]));s.getRange(p+2,2,detail.length,1).setNumberFormat('#,##0.00');s.getRange(p+2,3,detail.length,1).setNumberFormat('0');s.getRange(p+2,4,detail.length,1).setNumberFormat('0.0%');}else s.getRange(p+2,1).setValue('Нет операций за период');
  let pie=daTop_(rows.filter(x=>x.sum>0).map(x=>[x.c,x.sum]),7),bars=rows.map(x=>[daText_(x.c),x.sum/100,(x.limit||0)/100,x.limit===null?'':(x.limit-x.all)/100]),parts=detail.map(x=>[x.label,x.sum]);if(!wide)parts=daTop_(parts,5);
  const nn=Math.max(rows.length,parts.length,1)+1;daRows_(h,nn);const oldh=Number(h.getRange('T1').getValue())||2;h.getRange(1,1,Math.max(oldh,nn),10).clearContent();daWrite_(h,1,1,[['Категория','Расходы, ₽'],...pie.map(v=>[daText_(v[0]),v[1]/100])]);daWrite_(h,1,4,[['Категория','Траты за период','Лимит','Остаток'],...bars]);daWrite_(h,1,9,[['Описание','Сумма, ₽'],...parts.map(v=>[daText_(v[0]),v[1]/100])]);h.getRange('R1:T1').setValues([[rows.length,end,nn]]);
  s.getRange('A3').setValue(cache.source+' · '+Utilities.formatDate(new Date(cache.stamp),s.getParent().getSpreadsheetTimeZone(),'dd.MM HH:mm')+' · '+from+' — '+to);SpreadsheetApp.flush();const checks=s.getRange('H2:H4').getValues().flat();let pos=0;['A1:B'+Math.max(2,pie.length+1),'D1:G'+Math.max(2,bars.length+1),'I1:J'+Math.max(2,parts.length+1)].forEach((rg,i)=>{const show=checks[i]===true&&[pie.length,bars.length,parts.length][i]>0;daChart_(s,h,i,show,pos,rg);if(show)pos++;});
}
function daRenderLocal_(){const book=SpreadsheetApp.getActive(),s=book.getSheetByName(REPORT),h=book.getSheetByName(DA_TAB);if(!h)return;const l=LockService.getDocumentLock();l.waitLock(18000);try{daPaint_(s,h,daReadCache_(h));}catch(e){s.getRange('A3').setValue('Отчёт не пересчитан · '+e.message);throw e;}finally{l.releaseLock();}}
function refreshReport() {
  reportRefreshFromTabs_();
}

function daAfterSave_(){try{refreshReport();}catch(e){SpreadsheetApp.getActive().toast('Запись сохранена. Отчёт не обновлён: '+e.message,'Отчёт',8);}}
function financeReportEdit(e){if(!e||!e.range)return;const r=e.range,s=r.getSheet();if(s.getName()===BUDGET&&r.getColumn()<=2&&r.getLastRow()>=2){if(bdEvent_(e,'edit'))return;}if(frClearedRows_(r)){if(s.getName()===SPEND&&expenseEvent_(e,'edit'))return;frAfterRemoval_('sheet');return;}if(s.getName()!==REPORT){if(s.getName()!==SPEND&&s.getName()!==BUDGET)return;const b=s.getParent(),h=b.getSheetByName(DA_TAB);if(!h||String(h.getRange('P1').getValue()).indexOf('Подтверждённые строки')!==0)return;const l=LockService.getDocumentLock();if(!l.tryLock(12000))return;try{if(String(h.getRange('P1').getValue()).indexOf('Подтверждённые строки')===0)daSaveSheetSnapshot_(b,b.getSheetByName(REPORT),h);}finally{l.releaseLock();}return;}const hit=(y,x)=>r.getRow()<=y&&r.getLastRow()>=y&&r.getColumn()<=x&&r.getLastColumn()>=x;if([[2,1],[2,2],[2,4],[2,8],[3,8],[4,8],[5,8]].some(k=>hit(k[0],k[1])))daRenderLocal_();}
function onSelectionChange(e){if(!e||!e.range)return;const r=e.range,s=r.getSheet();if(s.getName()!==REPORT||r.getColumn()!==1||r.getNumRows()!==1||r.getNumColumns()!==1||r.getRow()<7)return;const h=s.getParent().getSheetByName(DA_TAB);if(!h||r.getRow()>6+Number(h.getRange('R1').getValue()))return;const cat=r.getDisplayValue();if(!cat)return;s.getParent().toast(r.getNote()||'Нет трат за период',cat,5);if(String(s.getRange('D2').getValue())===cat)return;s.getRange('D2').setValue(daText_(cat));daRenderLocal_();}
function daFromSheets_(b){const t=b.getSheetByName(SPEND),bs=b.getSheetByName(BUDGET),rows=x=>x.getRange(2,1,Math.max(1,x.getLastRow()-1),x.getName()===SPEND?6:4).getValues(),ids=new Set(),tx=[],limits=new Map();rows(t).forEach(v=>{const id=batchId_(v[5]);if(id&&!ids.has(id)&&frPresent_(v[0])&&frPresent_(v[1])&&frPresent_(v[3])){ids.add(id);tx.push([date_(v[0]),String(v[1]),String(v[2]||''),kopecks_(v[3])]);}});rows(bs).forEach(v=>{if(v[3]==='Готово'&&frPresent_(v[0])&&frPresent_(v[1]))limits.set(String(v[0]),kopecks_(v[1]));});return {tx:tx,bu:Array.from(limits)};}
function daSaveSheetSnapshot_(book,s,h){const snap=daFromSheets_(book);daPutCache_(h,snap.tx,snap.bu,batchScope_(),'Подтверждённые строки листов · без сверки с Gateway');daPaint_(s,h,daReadCache_(h));}
function financeReportInstall(){const b=SpreadsheetApp.getActive(),s=b.getSheetByName(REPORT),h=daInit_(b,s);if(!ScriptApp.getProjectTriggers().some(t=>t.getHandlerFunction()==='financeReportEdit'&&t.getTriggerSourceId()===b.getId()))ScriptApp.newTrigger('financeReportEdit').forSpreadsheet(b).onEdit().create();try{refreshReport();console.log('Готово: отчёт по данным Gateway');}catch(e){if(h.getRange('P1').getValue()==='Данные Gateway'){console.log('Сохранён последний снимок Gateway: '+e.message);return;}daSaveSheetSnapshot_(b,s,h);console.log('Отчёт собран из листов: '+e.message);}}
function financeAnalyticsSelfTest(){const m=daBuild_([['2026-11-30','Еда','Обед',1200],['2026-12-01','Еда',' Обед ',25000],['2026-12-02','Еда','ОБЕД',12550],['2026-12-02','Дорога','Обед',3000]],[['Еда',100000],['Кино',40000]],'2026-12-01','2026-12-02');const a=m.rows.find(x=>x.c==='Еда'),d=daDetails_(a);if(m.total!==40550||d.length!==1||d[0].sum!==37550||d[0].n!==2||a.limit-a.all!==61250||m.left!==101250||m.rows.length!==3)throw Error('Ошибка арифметики отчёта');console.log('PASS: границы дат, группы описаний, лимиты без трат, остаток за всё время.');}


function daCsvParse_(text){text=String(text||'').replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');if(!text.trim())throw Error('Файл пуст');const first=text.split('\n')[0];const sep=first.includes(';')?';':',';const rows=[];let row=[],field='',q=false,after=false,line=1,start=1;
  function end(){row.push(field);if(row.length!==1||row[0].trim()!=='')rows.push({line:start,v:row});row=[];field='';after=false;}
  for(let i=0;i<text.length;i++){const ch=text[i];if(q){if(ch==='"'){if(text[i+1]==='"'){field+='"';i++;}else{q=false;after=true;}}else{field+=ch;if(ch==='\n')line++;}continue;}
    if(ch===sep){row.push(field);field='';after=false;}else if(ch==='\n'){end();line++;start=line;}else if(ch==='"'&&!field&&!after){q=true;}else if(ch==='"'||after){throw Error('Строка '+line+': проверьте кавычки и разделитель');}else field+=ch;}
  if(q)throw Error('Строка '+start+': не закрыты кавычки');end();return rows;}
function daCsvPrepare_(text){const rs=daCsvParse_(text);if(!rs.length)throw Error('Нет заголовка');const h=rs.shift().v.map(x=>x.trim().toLowerCase());const ru=h[0]==='дата'&&h[1]==='категория'&&h[2]==='описание'&&['сумма, ₽','сумма, руб.','сумма','сумма в рублях','сумма, руб','сумма (руб.)'].includes(h[3]);const en=h.join('|')==='date|category|description|amount_kopecks';const six=ru&&h.length===6&&h[4]==='отправить'&&h[5]==='результат';if(!(en||(ru&&(h.length===4||six))))throw Error('Не распознаны заголовки. Скачайте шаблон или используйте CSV-экспорт Gateway.');
  const good=[],errors=[];let skipped=0;rs.forEach(x=>{try{const v=x.v;if(v.length!==h.length)throw Error('Ожидалось полей: '+h.length);if(six&&v.slice(0,4).every(y=>!y.trim())){skipped++;return;}if(six&&v[5].trim()){if(/^Готово\s*[·•]\s*ID\s+\d+$/.test(v[5].trim())){skipped++;return;}throw Error('В колонке «Результат» уже есть статус. Сверьте расход перед повторной отправкой');}const date=v[0].trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date)throw Error('Введите дату в формате ГГГГ-ММ-ДД');if(!v[1].trim())throw Error('Заполните категорию');const amt=ru?kopecks_(v[3]):Number(v[3]);if((en&&!/^\d+$/.test(v[3].trim()))||!Number.isSafeInteger(amt)||amt<=0)throw Error('Сумма должна быть положительной');good.push({line:x.line,v:[date,v[1].trim(),v[2],amt]});}catch(e){errors.push({line:x.line,error:e.message});}});return {good:good,errors:errors,skipped:skipped};}
function daCsvDigest_(t){return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,String(t),Utilities.Charset.UTF_8));}
function financeCsvPreview(t){const p=daCsvPrepare_(t);return {valid:p.good.length,rejected:p.errors.length,skipped:p.skipped,errors:p.errors.slice(0,40),digest:daCsvDigest_(t)};}
function financeCsvImportFile(t,digest){if(daCsvDigest_(t)!==digest)throw Error('Файл изменился. Повторите проверку');const scope=batchScope_();if(!scope)throw Error('Сначала войдите через меню «Личные финансы»');const p=daCsvPrepare_(t);if(!p.good.length)throw Error('Нет строк для отправки');const cache=CacheService.getUserCache(),key='csv-v2:'+scope+':'+digest,lock=LockService.getUserLock();lock.waitLock(20000);
  try{const seen=cache.get(key);if(seen){if(seen==='pending')throw Error('Файл уже отправлялся. Сверьте список трат, прежде чем повторять импорт');return JSON.parse(seen);}
    const quote=s=>'"'+String(s).replace(/"/g,'""')+'"';const body='date,category,description,amount_kopecks\r\n'+p.good.map(x=>x.v.map(quote).join(',')).join('\r\n')+'\r\n';const bytes=Utilities.newBlob(body,'text/csv').getBytes();if(bytes.length>1048576)throw Error('Разделите CSV на файлы размером до 1 МБ');cache.put(key,'pending',21600);let result;
    try{result=JSON.parse(fbtnRequest_('/api/transactions/import.csv','post',bytes).getContentText('UTF-8'));}catch(e){throw Error('Импорт не подтверждён: '+e.message+'. Сначала обновите список трат, чтобы не создать дубли.');}
    if(!Number.isInteger(result.accepted)||!Number.isInteger(result.rejected)||result.accepted+result.rejected!==p.good.length)throw Error('Неожиданный ответ Gateway. Проверьте расходы перед повторным импортом');const errors=p.errors.concat((result.errors||[]).map(x=>({line:p.good[x.index]?p.good[x.index].line:'?',error:x.error==='budget exceeded'?'Превышен лимит бюджета':x.error}))).sort((a,b)=>a.line-b.line);
    const out={accepted:result.accepted,rejected:p.errors.length+result.rejected,skipped:p.skipped,errors:errors.slice(0,100)};cache.put(key,JSON.stringify(out),21600);if(out.accepted){try{financeNativeRefresh();}catch(e){out.notice='Расходы записаны. Обновите список трат.';}try{refreshReport();}catch(e){out.notice=(out.notice||'')+' Расходы записаны, но не удалось обновить отчёт.';}}return out;
  }finally{lock.releaseLock();}}
function financeCsvSelfTest(){const p=daCsvPrepare_('\uFEFFДата;Категория;Описание;Сумма, ₽\r\n2026-12-01;Еда;"Обед; чай";250,50\r\n2026-12-02;Еда;Брак;-1\r\n2026-02-31;Еда;Нет;1,20\r\n2026-12-03;Еда;"Две\nстроки";1,20\r\n2026-12-04;;нет;1');if(p.good.length!==2||p.errors.length!==3||p.good[0].v[3]!==25050||p.errors[2].line!==7)throw Error('Ошибка проверки CSV');console.log('PASS: UTF-8 BOM, ₽, десятичная запятая, кавычки, дата, номера строк и частичный отказ.');}

function financeShowCsv(){SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput("<!DOCTYPE html><html lang=\"ru\"><meta charset=\"utf-8\"><style>body{font:14px Arial,sans-serif;color:#203941;margin:22px;line-height:1.55}h3{margin:0;color:#155961}button,.dl{display:inline-block;font:600 13px Arial;padding:9px 13px;border:0;border-radius:5px;background:#166c70;color:white;text-decoration:none;cursor:pointer;margin:8px 4px 8px 0}button:disabled{opacity:.45}input{display:block;margin:10px 0}pre{white-space:pre-wrap;max-height:180px;overflow:auto;background:#edf5f4;padding:10px}label{font-weight:bold}</style><h3>Импорт трат из CSV</h3><p>Порядок колонок в шаблоне: дата, категория, описание и сумма в рублях. Например, <b>250,50</b> означает 250 рублей 50 копеек. Разделитель — точка с запятой.</p><a id=\"dl\" class=\"dl\" download=\"Траты-шаблон.csv\">Скачать пример CSV</a><input type=\"file\" id=\"file\" accept=\".csv,text/csv\"><details><summary>Или вставить CSV текстом</summary><textarea id=\"pasteCSV\" aria-label=\"CSV текстом\" rows=\"4\" style=\"width:97%\" placeholder=\"Дата;Категория;Описание;Сумма, ₽\"></textarea><br><button id=\"demo\" type=\"button\">Подставить пример в поле</button></details><label>Кодировка <select id=\"enc\"><option value=\"utf-8\">UTF-8</option><option value=\"windows-1251\">Windows-1251</option></select></label><div><button id=\"preview\">1. Проверить файл</button><button id=\"save\" disabled>2. Записать в базу</button></div><pre id=\"msg\" role=\"status\">Проверка файла ничего не записывает.</pre><script>const $=i=>document.getElementById(i);let text='',hash='',busy=false,version=0;const msg=s=>$('msg').textContent=s;const sample='﻿Дата;Категория;Описание;Сумма, ₽\\r\\n2026-12-01;Еда;Обед;250,50\\r\\n2026-12-02;Еда;Обед;100,00\\r\\n';$('dl').href=URL.createObjectURL(new Blob([sample],{type:'text/csv;charset=utf-8'}));function reset(){version++;hash='';$('save').disabled=true;msg('Проверьте выбранный файл.')} $('file').onchange=()=>{$('pasteCSV').value='';reset();};$('pasteCSV').oninput=()=>{$('file').value='';reset();};$('demo').onclick=()=>{$('file').value='';$('pasteCSV').value=sample;reset();};$('enc').onchange=reset;function errors(r){return (r.errors||[]).map(x=>'Строка '+x.line+' — '+x.error).join('\\n')+(r.rejected>(r.errors||[]).length?'\\nПоказаны первые '+r.errors.length+' ошибок.':'')}function fail(e){busy=false;$('preview').disabled=false;$('save').disabled=true;msg(e.message||String(e));} $('preview').onclick=async()=>{if(busy)return;const f=$('file').files[0];const paste=$('pasteCSV').value;if(!f&&!paste.trim())return msg('Выберите CSV-файл или вставьте текст');if((f&&f.size>1048576)||(!f&&new Blob([paste]).size>1048576))return msg('Разделите файл на части до 1 МБ');const v=version;busy=true;$('preview').disabled=true;$('save').disabled=true;try{text=f?new TextDecoder($('enc').value,{fatal:true}).decode(await f.arrayBuffer()):paste;google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{busy=false;$('preview').disabled=false;if(version!==v)return;hash=r.digest;$('save').disabled=!r.valid;msg('Готово к записи: '+r.valid+' · ошибок: '+r.rejected+' · пропущено: '+r.skipped+'\\n'+errors(r));}).financeCsvPreview(text);}catch(e){fail(e);}};$('save').onclick=()=>{if(!hash||busy)return;busy=true;$('save').disabled=true;$('preview').disabled=true;msg('Записываем проверенные строки…');google.script.run.withFailureHandler(fail).withSuccessHandler(r=>{busy=false;$('preview').disabled=false;hash='';msg('Принято: '+r.accepted+' · отклонено: '+r.rejected+' · пропущено: '+r.skipped+'\\n'+errors(r)+(r.notice?'\\n'+r.notice:''));}).financeCsvImportFile(text,hash);};</script></html>").setWidth(550).setHeight(525),"Импорт CSV");}

function financeVerifyReportAndCsv(){financeAnalyticsSelfTest();financeCsvSelfTest();financeReportInstall();}

function financeCheckAnalyticsConnection(){const p=PropertiesService.getUserProperties(),base=p.getProperty('financeBase')||'',token=p.getProperty('financeToken');if(!base||!token){console.log('Нет активного подключения');return;}const d=daDates_(SpreadsheetApp.getActive().getSheetByName(REPORT));for(const path of ['/ready','/api/transactions','/api/budgets','/api/reports/summary?from='+d[0]+'&to='+d[1]]){try{const r=UrlFetchApp.fetch(base+path,{method:'get',headers:path==='/ready'?{}:{Authorization:'Bearer '+token},followRedirects:false,muteHttpExceptions:true});console.log(path.split('?')[0]+' HTTP '+r.getResponseCode()+' '+(r.getHeaders()['Content-Type']||''));}catch(e){console.log(path.split('?')[0]+' · нет соединения');}}}


// Очистка представления отчёта. Эти функции не удаляют записи в Gateway.
function frPresent_(v){return v!==null && v!=='' && (typeof v!=='string'||v.trim()!=='');}
function frHasInputs_(b){return [[SPEND,4],[BUDGET,2]].some(([name,width])=>{const s=b.getSheetByName(name);if(!s)throw Error('Не найден лист «'+name+'»');const n=s.getLastRow()-1;return n>0&&s.getRange(2,1,n,width).getValues().some(row=>row.some(frPresent_));});}
function frEmpty_(b,s,h,source){daPutCache_(h,[],[],batchScope_()||'-',source);let dates;try{dates=daDates_(s);}catch(e){dates=['',''];}daPaint_(s,h,daReadCache_(h),dates);if(!dates[0])s.getRange('A3').setValue(source+' · выберите период для обновления');}
function financeResetReport(){const b=SpreadsheetApp.getActive(),s=b.getSheetByName(REPORT),lock=LockService.getDocumentLock();lock.waitLock(22000);try{frEmpty_(b,s,daInit_(b,s),'Отчёт сброшен вручную');}finally{lock.releaseLock();}b.toast('Сброшены категории, суммы и диаграммы. Траты и бюджеты сохранены.','Отчёт',4);}
function frRemovalSnapshot_(book){const snap=daFromSheets_(book);return {tx:snap.tx,bu:snap.bu,empty:!snap.tx.length&&!snap.bu.length};}
function frAfterRemoval_(mode){const b=SpreadsheetApp.getActive(),s=b.getSheetByName(REPORT),lock=LockService.getDocumentLock();lock.waitLock(22000);try{const h=daInit_(b,s),data=frRemovalSnapshot_(b);if(data.empty){frEmpty_(b,s,h,'Отчёт сброшен после удаления');return 'Отчёт сброшен.';}daPutCache_(h,data.tx,data.bu,batchScope_(),'Подтверждённые строки листов · после удаления');let dates;try{dates=daDates_(s);}catch(e){frEmpty_(b,s,h,'Отчёт сброшен · проверьте период');return 'Отчёт сброшен. Проверьте период.';}daPaint_(s,h,daReadCache_(h),dates);return 'Отчёт пересчитан по оставшимся подтверждённым строкам.';}finally{lock.releaseLock();}}
function frClearedRows_(r){const s=r.getSheet(),width=s.getName()===SPEND?4:s.getName()===BUDGET?2:0;if(!width||r.getColumn()>width||r.getLastRow()<2)return false;const a=Math.max(2,r.getRow()),n=r.getLastRow()-a+1;if(!n)return false;const v=s.getRange(a,1,n,width).getValues();return v.some(row=>row.every(x=>!frPresent_(x)))&&s.getRange(a,r.getColumn(),n,Math.min(width,r.getLastColumn())-r.getColumn()+1).isBlank();}
function financeInstallReportReset(){const b=SpreadsheetApp.getActive(),s=b.getSheetByName(REPORT);const used=ScriptApp.getProjectTriggers().filter(t=>t.getTriggerSourceId()===b.getId()).map(t=>t.getHandlerFunction());if(!used.includes('financeReportEdit'))ScriptApp.newTrigger('financeReportEdit').forSpreadsheet(b).onEdit().create();if(!used.includes('financeNativeChanged'))ScriptApp.newTrigger('financeNativeChanged').forSpreadsheet(b).onChange().create();const img=s.getImages().find(x=>x.getAltTextTitle()==='Сбросить отчёт'||x.getScript()==='financeResetReport')||s.insertImage(Utilities.newBlob(Utilities.base64Decode('iVBORw0KGgoAAAANSUhEUgAAAK4AAAAiBAMAAAA0UP9+AAAAJFBMVEX////7/Pzy9vbc5ebL2dq1ycqbtrhrk5ZRgIM4bnEfW18VVFh0t9inAAACGElEQVR42t2VP2gTcRTHP/dLrrRmOWzF4nQNJToIhpItSy0E6aIHRYJDIREkiEtRi6VDpUKoVCvt0Dp0aMAphkAqitX6J7oKoTiKtDc0tGCHSAkoud45pEkNbaOS/AR9073f792Hx/e+7x3ICQVYbjY0BEIClmUQeCSokEGQkcD1ICR9N+GRgs1I6/evcgsyuFZyJPFHjGcfjH1n7prMeZl2xfLq3SbMsedn/25G56z1xw8bxxZr+037uvBOTnyM9Q77Pp+KWqPbMb81mY/Hg8fi6fNwxBc0AKzR7disCdO3Mv0pbWnh3OUrJqS0Q/R1MmfBsTbG7sPi9RTJzsEpkhvjJmRpe8G9xd3CZOfg1Px067IGUJqZWzKr2UFcu7zh+rpLEGgvrSZ6Alt2YqDDj5WtqUv0BLaq2Sd3+5ns7/hMU2wTXbCKruzYaMAXZfdu9uoK2OjKDsBRBzC/hbKFun4QlY28L970vS8/XFMXZvaO1RP9QNuTX/hXMd6CohUcoVOw8WI6LkEB+Fp1qH8NBKbjAnDPPwfdPqCRWj8MRNesvJE7qcKrS6o3kmvpEJHXp9dR9UrJSheISK6lo/qSz1rbKvbW1ff40MQDLdx65yZcGLtIePPRDcLfb+t0Vypmn0ahfFEVY2jknb/+XOzFcNBoaC7+tT15mA6N7of/43/RBG5RCtaQp4Mhww4IZAhhICDUdGwIafEDmhufvIHaMsMAAAAASUVORK5CYII='),'image/png','reset.png'),5,1);img.setAnchorCell(s.getRange('E1')).setAnchorCellXOffset(4).setAnchorCellYOffset(1).setWidth(174).setHeight(34).setAltTextTitle('Сбросить отчёт').setAltTextDescription('Очистить только отчёт. Траты и бюджеты сохранятся.').assignScript('financeResetReport');if(!frHasInputs_(b))frAfterRemoval_('sheet');SpreadsheetApp.flush();if(img.getScript()!=='financeResetReport')throw Error('Не удалось привязать кнопку');console.log('Кнопка «Сбросить отчёт» установлена на листе '+s.getName()+' в '+img.getAnchorCell().getA1Notation());}


// Тесты с данными в памяти. Запуск не изменяет таблицу или базу.
function financeTestReportReset(){const d='2026-12-10',r=(id,c,sum)=>[d,c,'Пример',sum,false,'Готово · ID '+id],limit=['Еда',100,false,'Готово'];const examples=[['Две траты',[r(1,'Еда',25),r(2,'Авто',11)],[limit],3600,10000,['Авто','Еда']],['После удаления одной траты',[r(1,'Еда',25)],[limit],2500,10000,['Еда']],['Последняя трата удалена, бюджет остался',[],[limit],0,10000,['Еда']],['Бюджет удалён, трата осталась',[r(2,'Авто',11)],[],1100,0,['Авто']],['Обе вкладки пусты',[],[],0,0,[]],['Остались только пометки в служебных ячейках',[['','','','',false,'Готово · ID 1']],[['','',false,'Готово']],0,0,[]]];for(const [title,expenses,budgets,sum,lim,names] of examples){const fake={getSheetByName(name){const rows=name===SPEND?expenses:budgets;return {getLastRow:()=>rows.length+1,getName:()=>name,getRange:()=>({getValues:()=>rows})};}};const snap=frRemovalSnapshot_(fake),v=daBuild_(snap.tx,snap.bu,'2026-12-01','2026-12-31');if(snap.empty!==(names.length===0)||v.total!==sum||v.limit!==lim||JSON.stringify(v.rows.map(x=>x.c).sort())!==JSON.stringify(names))throw Error(title);console.log('OK · '+title);}}

// Cloud sheet integration with the existing authenticated Go endpoint.
// Row metadata follows inserts and sorts. User properties survive removing the row.
function bdContext_(book) {
  const sh=book.getSheetByName(BUDGET), scope=batchScope_();
  if(!sh)throw Error('Не найден лист «Бюджеты».');
  if(!scope)throw Error('Сначала войдите через «Личные финансы → Подключение и вход».');
  return {book,sh,scope,prefix:'budget-delete-v1.'+sh.getSheetId()+'.'+scope+'.',p:PropertiesService.getUserProperties()};
}
function bdLock_(fn){const l=LockService.getDocumentLock();l.waitLock(22000);try{return fn();}finally{l.releaseLock();}}
function bdRows_(s){const n=s.getLastRow()-1;return n>0?s.getRange(2,1,n,4).getValues():[];}
function bdKey_(c,name){return c.prefix+Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,name,Utilities.Charset.UTF_8));}
function bdMarks_(c){const list=[];for(const m of c.sh.createDeveloperMetadataFinder().withKey('FinanceBudgetDeleteV1').find()){
  const key=String(m.getValue()),r=m.getLocation().getRow();if(r&&r.getSheet().getSheetId()===c.sh.getSheetId()&&key.startsWith(c.prefix))list.push({key,row:r.getRow(),m});
}return list;}
function bdRemember_(c,row,bu){if(!bu||typeof bu.category!=='string'||!bu.category.trim()||!Number.isSafeInteger(bu.limit)||bu.limit<=0)throw Error('Gateway не подтвердил категорию и лимит');const key=bdKey_(c,bu.category),marks=bdMarks_(c);
  if(!marks.some(x=>x.key===key&&x.row===row))c.sh.getRange(row,1,1,c.sh.getMaxColumns()).addDeveloperMetadata('FinanceBudgetDeleteV1',key,SpreadsheetApp.DeveloperMetadataVisibility.PROJECT);
  for(const x of marks){if(x.key===key&&x.row!==row)x.m.remove();if(x.row===row&&x.key!==key){x.m.remove();c.p.deleteProperty(x.key);}}
  c.p.setProperty(key,JSON.stringify({category:bu.category,limit:bu.limit}));
}
function bdForget_(c,key){bdMarks_(c).filter(x=>x.key===key).forEach(x=>x.m.remove());c.p.deleteProperty(key);}
function bdRowBudget_(v){try{const category=String(v[0]||'').trim();return category&&v[3]==='Готово'?{category,limit:kopecks_(v[1])}:null;}catch(e){return null;}}
function bdPlan_(mode,first,last,rows,bindings,marks){
  const names=new Set(rows.map(v=>String(v[0]||'').trim()).filter(Boolean)),out=[];
  for(const a of bindings){const hits=marks.filter(x=>x.key===a.key);if(names.has(a.b.category)||hits.length>1)continue;
    if(!hits.length){if(mode==='change'||mode==='manual')out.push({...a,row:0});continue;}
    const r=hits[0].row,v=rows[r-2]||['','','',''];if(mode==='change'||(mode==='edit'&&(r<first||r>last)))continue;
    if(v[0]===''&&v[1]===''&&(v[3]===''||v[3]==='Готово'))out.push({...a,row:r});}
  return out;
}
function bdDrop_(bu){const path='/api/budgets?category='+encodeURIComponent(bu.category)+'&expected_limit='+encodeURIComponent(bu.limit);
  try{const res=api_(path,'delete');if(res!==null)throw Error('Gateway не подтвердил удаление кодом 204.');}
  catch(e){if(e.httpCode!==404||api_('/api/budgets','get').some(b=>b.category===bu.category))throw e;}
}
function bdDeletedReport_(book,count){if(!count)return;try{refreshReport();book.toast('Удалено бюджетов: '+count+'. Отчёт обновлён.','Бюджеты',5);}catch(e){book.toast('Удаление подтверждено. Повторите «Обновить отчёт», когда Gateway будет доступен.','Бюджеты',8);}}
function bdEditorOwn_(e){const me=String(Session.getEffectiveUser().getEmail()||'').toLowerCase(),actor=String(e.user&&e.user.getEmail()||'').toLowerCase();return !!me&&me===actor;}
function bdEvent_(e,mode){const b=e.source,s=mode==='edit'?e.range.getSheet():b.getActiveSheet();if(!s||s.getName()!==BUDGET)return;
  if(mode==='edit'&&(e.range.getColumn()>2||e.range.getLastRow()<2))return;
  if(!bdEditorOwn_(e)||!batchScope_()){if(mode==='change'||frClearedRows_(e.range))b.toast('Автоудаление не подтверждено. Используйте «Удалить бюджет из базы…».','Бюджеты',6);return;}
  let done=0;
  try{bdLock_(()=>{const c=bdContext_(b),rows=bdRows_(s),marks=bdMarks_(c);
    const bindings=Object.entries(c.p.getProperties()).filter(([k])=>k.startsWith(c.prefix)).map(([key,v])=>({key,b:JSON.parse(v)}));
    const lo=mode==='edit'?e.range.getRow():0,hi=mode==='edit'?e.range.getLastRow():0;
    if(mode==='edit'){for(const x of marks){if(x.row<lo||x.row>hi)continue;const a=bindings.find(y=>y.key===x.key),v=rows[x.row-2];if(!a||!v)continue;
      let changed=!!v[0]&&String(v[0]).trim()!==a.b.category;try{if(v[1]!==''&&kopecks_(v[1])!==a.b.limit)changed=true;}catch(_){changed=true;}
      if(changed)bdForget_(c,x.key);}}
    for(const x of bdPlan_(mode,lo,hi,rows,bindings,marks)){if(!c.p.getProperty(x.key))continue;
      if(!bdPlan_(mode,lo,hi,bdRows_(s),[x],bdMarks_(c)).length)continue;
      bdDrop_(x.b);done++;if(x.row){const v=s.getRange(x.row,1,1,4).getValues()[0];if(v[0]===''&&v[1]===''&&(v[3]===''||v[3]==='Готово')){s.getRange(x.row,3).setValue(false);s.getRange(x.row,4).clearContent();}}
      bdForget_(c,x.key);
    }
  });}catch(err){b.toast('Не все удаления подтверждены. '+err.message+' Проверьте бюджет через меню.','Бюджеты',10);throw err;}finally{bdDeletedReport_(b,done);}
  return done;
}
// A manual action also covers pre-existing budgets erased before tracking began.
function financeRemoveBudgetFromDB(){const b=SpreadsheetApp.getActive(),c=bdContext_(b),ui=SpreadsheetApp.getUi(),rows=bdRows_(c.sh),remote=api_('/api/budgets','get');
  const r=b.getActiveRange(),row=r&&r.getSheet().getSheetId()===c.sh.getSheetId()&&r.getNumRows()===1?r.getRow():0;
  const local=row>=2?bdRowBudget_(rows[row-2]||[]):null;let target;
  if(local){if(rows.filter(v=>String(v[0]).trim()===local.category).length!==1)throw Error('Категория повторяется на листе. Сначала устраните дубликаты.');
    const saved=remote.find(x=>x.category===local.category);if(saved&&saved.limit!==local.limit)throw Error('Лимит в базе изменился. Удаление отменено.');target=local;
  }else{const visible=new Set(rows.map(v=>String(v[0]||'').trim())),choices=remote.filter(x=>!visible.has(x.category));
    if(!choices.length){ui.alert('Выделите одну строку со статусом «Готово» на листе «Бюджеты». Скрытых на листе бюджетов в базе нет.');return;}
    const ans=ui.prompt('Бюджеты, которых уже нет на листе',choices.map(x=>x.category+' — '+x.limit/100+' ₽').join('\n')+'\nВведите название одной категории.',ui.ButtonSet.OK_CANCEL);
    if(ans.getSelectedButton()!==ui.Button.OK)return;target=choices.find(x=>x.category===ans.getResponseText().trim());if(!target)throw Error('Такой категории нет в списке.');}
  if(ui.alert('Удалить бюджет из базы?',target.category+' — '+target.limit/100+' ₽. Расходы в этой категории сохранятся.',ui.ButtonSet.YES_NO)!==ui.Button.YES)return;
  bdLock_(()=>{const now=bdContext_(b),again=bdRows_(c.sh),matches=again.filter(v=>String(v[0]).trim()===target.category);
    if(now.scope!==c.scope)throw Error('Аккаунт изменился. Удаление отменено.');
    const v=local?bdRowBudget_(again[row-2]||[]):null;if(local?(!v||v.category!==target.category||v.limit!==target.limit||matches.length!==1):matches.length!==0)throw Error('Строки изменились. Удаление отменено.');
    bdDrop_(target);if(local){const after=bdRowBudget_(c.sh.getRange(row,1,1,4).getValues()[0]);if(after&&after.category===target.category&&after.limit===target.limit)c.sh.getRange(row,1,1,4).clearContent();}
    bdForget_(c,bdKey_(c,target.category));
  });bdDeletedReport_(b,1);
}
function financeBindSavedBudgets(){const b=SpreadsheetApp.getActive(),n=bdLock_(()=>{const c=bdContext_(b),rows=bdRows_(c.sh);if(!rows.some(bdRowBudget_))return 0;
  const saved=new Map(api_('/api/budgets','get').map(x=>[x.category,x.limit])),counts=new Map();rows.forEach(v=>{const k=String(v[0]).trim();counts.set(k,(counts.get(k)||0)+1);});let n=0;
  rows.forEach((v,i)=>{const a=bdRowBudget_(v);if(a&&counts.get(a.category)===1&&saved.get(a.category)===a.limit){bdRemember_(c,i+2,a);n++;}});return n;});b.toast('Подтверждённых бюджетов для автоудаления: '+n+'.','Бюджеты',5);return n;}
function financeInstallBudgetDeletion(){const b=SpreadsheetApp.getActive(),ids=ScriptApp.getProjectTriggers().filter(t=>t.getTriggerSourceId()===b.getId()).map(t=>t.getHandlerFunction());
  if(!ids.includes('financeReportEdit'))ScriptApp.newTrigger('financeReportEdit').forSpreadsheet(b).onEdit().create();
  if(!ids.includes('financeNativeChanged'))ScriptApp.newTrigger('financeNativeChanged').forSpreadsheet(b).onChange().create();
  const candidates=bdRows_(b.getSheetByName(BUDGET)).filter(bdRowBudget_).length;
  const n=candidates&&batchScope_()?financeBindSavedBudgets():0;console.log('Обработчики удаления бюджета готовы. Видимых сохранённых строк: '+candidates+'. Привязано: '+n+'. Удалений при установке нет.');}
function financeTestBudgetDeletion(){const p={key:'K',b:{category:'Еда',limit:12000}},mark={key:'K',row:2};const cases=[
  ['Очистка A:B','edit',[['','',false,'Готово']],[mark],2,2,1],['Только категория','edit',[['',120,false,'Готово']],[mark],2,2,0],['Только сумма','edit',[['Еда','',false,'Готово']],[mark],2,2,0],
  ['Иная строка','edit',[['','',false,'Готово']],[mark],3,3,0],['Удалена строка','change',[],[],0,0,1],['Есть дубликат','change',[['Еда',120,false,'Готово']],[],0,0,0],['Нет привязки','edit',[],[],2,2,0]];
  for(const [name,mode,rows,marks,lo,hi,want] of cases){if(bdPlan_(mode,lo,hi,rows,[p],marks).length!==want)throw Error(name);console.log('OK · '+name);}}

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
  SpreadsheetApp.getUi().alert('Привязано трат: '+count[0]+'. Пропущено: '+count[1]+'.');
}
function trackNewExpense_(sheet,row,tx) {
  const c=expenseContext_(sheet.getParent(),sheet);
  bindExpense_(c,row,tx,marks_(c));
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
    const c=expenseContext_(b,s);
    const done=withExpenseLock_(()=>runExpenseSync_(c,mode,e.range));
    if(done) {refreshReport();b.toast('Удалено трат: '+done+'. Отчёт обновлён.');}return done;
  } catch(e) {
    b.toast('Сверьте удаления через меню после восстановления связи или входа. '+e.message);throw e;
  }
}
function reviewExpenseDeletes() {
  const b=SpreadsheetApp.getActive(),s=b.getSheetByName(SPEND);if(!s)throw Error('Нет листа «Траты».');
  const c=expenseContext_(b,s);

  const list=candidates_(c,'manual'); const ui=SpreadsheetApp.getUi();
  if(!list.length){refreshReport();ui.alert('Нет ожидающих удалений. Отчёт обновлён.');return;}
  if(ui.alert('Удалить из базы?', 'ID: '+list.map(x=>x.id).join(', ')+'. Операция необратима.',ui.ButtonSet.YES_NO)!==ui.Button.YES)return;
  const n=withExpenseLock_(()=>runExpenseSync_(c,'manual',null,new Set(list.map(x=>x.id))));
  refreshReport();b.toast('Удалено трат: '+n+'.');
}
