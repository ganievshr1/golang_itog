// The input tabs decide which records are visible; Gateway confirms saved data.
function reportSources_(book) {
  const spend = book.getSheetByName('Траты');
  const budgets = book.getSheetByName('Бюджеты');
  if (!spend || !budgets) throw Error('Нужны листы «Траты» и «Бюджеты».');
  function rows(s, width) {
    const n = s.getLastRow() - 1;
    return n > 0 ? s.getRange(2, 1, n, width).getValues() : [];
  }
  const ids = new Map(), names = new Set();
  for (const [date, cat, , amount, , status] of rows(spend, 6)) {
    const m = /^Готово\s*[·•]\s*ID\s+([1-9]\d*)\s*$/.exec(String(status));
    if (m && date !== '' && String(cat).trim() && amount !== '') ids.set(m[1], String(cat).trim());
  }
  for (const [cat, limit, , status] of rows(budgets, 4)) {
    const name = String(cat).trim();
    if (name && limit !== '' && String(status).trim() === 'Готово') names.add(name);
  }
  return {ids, names};
}

function reportRecords_(sources, get) {
  const tx = sources.ids.size ? get('/api/transactions', 'get') : [];
  const bu = sources.names.size ? get('/api/budgets', 'get') : [];
  return {
    tx: tx.filter(t => sources.ids.get(String(t.id)) === t.category)
      .map(t => [t.date, t.category, t.description || '', t.amount]),
    bu: bu.filter(b => sources.names.has(b.category)).map(b => [b.category, b.limit])
  };
}

function reportPlain_(sheet, data, from, to) {
  const cats = new Map();
  function line(name) {
    if (!cats.has(name)) cats.set(name, {spent: 0, limit: 0});
    return cats.get(name);
  }
  data.bu.forEach(([name, limit]) => { line(name).limit = limit; });
  let total = 0;
  data.tx.forEach(([date, name, , amount]) => {
    const row = line(name);
    if (from <= date && date <= to) { row.spent += amount; total += amount; }
  });
  const result = Array.from(cats).sort(([a],[b]) => a.localeCompare(b, 'ru')).map(([name, r]) => [
    /^[\s]*[=+@'-]/.test(name) ? "'" + name : name,
    r.spent / 100, r.limit / 100, r.limit > 0 ? r.spent / r.limit : ''
  ]);
  const previous = sheet.getLastRow() - 6;
  if (previous > 0) sheet.getRange(7, 1, previous, 4).clearContent().clearNote();
  sheet.getRange('B4').setValue(total / 100);
  if (!result.length) return;
  const need = 6 + result.length - sheet.getMaxRows();
  if (need > 0) sheet.insertRowsAfter(sheet.getMaxRows(), need);
  sheet.getRange(7, 1, result.length, 4).setValues(result);
  sheet.getRange(7, 2, result.length, 2).setNumberFormat('0.00');
  sheet.getRange(7, 4, result.length, 1).setNumberFormat('0.00%');
}

function reportRefreshFromTabs_() {
  const book = SpreadsheetApp.getActive(), sheet = book.getSheetByName('Отчёт');
  if (!sheet) throw Error('Не найден лист «Отчёт».');
  const rich = typeof daPaint_ === 'function';
  const lock = rich ? LockService.getDocumentLock() : LockService.getScriptLock();
  lock.waitLock(22000);
  try {
    const sources = reportSources_(book);
    const empty = !sources.ids.size && !sources.names.size;
    if (empty && rich) {
      frEmpty_(book, sheet, daInit_(book, sheet), 'Нет сохранённых строк на листах');
      return;
    }
    if (empty) { reportPlain_(sheet, {tx: [], bu: []}, '', ''); return; }
    const dates = sheet.getRange('A2:B2').getValues()[0].map(date_);
    if (dates[0] > dates[1]) throw Error('Начало периода позже окончания.');
    const data = reportRecords_(sources, api_);
    if (rich) {
      const h = daInit_(book, sheet);
      daPutCache_(h, data.tx, data.bu, batchScope_(), 'Строки листов, проверенные в Gateway');
      daPaint_(sheet, h, daReadCache_(h), dates);
    } else {
      reportPlain_(sheet, data, dates[0], dates[1]);
    }
  } catch (e) {
    if (rich) sheet.getRange('A3').setValue('Отчёт не обновлён · ' + e.message);
    book.toast('Не удалось обновить отчёт. ' + e.message, 'Отчёт', 7);
    throw e;
  } finally { lock.releaseLock(); }
}
