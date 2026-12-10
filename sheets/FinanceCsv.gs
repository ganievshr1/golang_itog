/** @OnlyCurrentDoc */
function showFinanceCsv() {
  SpreadsheetApp.getUi().showModalDialog(
    HtmlService.createHtmlOutputFromFile('FinanceCsv').setWidth(475).setHeight(420),
    'Импорт и экспорт CSV');
}

function financeCsvRequest_(path, options) {
  const props = PropertiesService.getUserProperties();
  const base = props.getProperty('financeBase');
  const token = props.getProperty('financeToken');
  if (!base || !token) throw Error('Сначала откройте «Подключение и вход».');
  options.headers = {Authorization: 'Bearer ' + token, Accept: options.method === 'get' ? 'text/csv' : 'application/json'};
  options.followRedirects = false;
  options.muteHttpExceptions = true;
  const r = UrlFetchApp.fetch(base + path, options);
  const code = r.getResponseCode();
  if (code !== 200) {
    let msg = '';
    try { msg = JSON.parse(r.getContentText('UTF-8')).error || ''; } catch (_) {}
    throw Error('HTTP ' + code + (msg ? ' — ' + msg : ''));
  }
  return r;
}

function downloadExpenseCsv() {
  const r = financeCsvRequest_('/api/transactions/export.csv', {method: 'get'});
  return {name: 'transactions.csv', b64: Utilities.base64Encode(r.getContent())};
}

function downloadReportCsv() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(REPORT);
  if (!sheet || sheet.getRange('B4').isBlank()) throw Error('Сначала выберите «Обновить отчёт».');
  const rows = sheet.getRange(1, 1, Math.max(6, sheet.getLastRow()), 4).getDisplayValues();
  const cell = s => {
    s = String(s);
    if (/^[\t\r\n]|^\s*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  const csv = '\uFEFF' + rows.map(row => row.map(cell).join(';')).join('\r\n') + '\r\n';
  return {name: 'report.csv', b64: Utilities.base64Encode(csv, Utilities.Charset.UTF_8)};
}

function uploadExpenseCsv(b64, encoding) {
  if (!['utf-8', 'windows-1251'].includes(encoding)) throw Error('Выберите кодировку.');
  if (typeof b64 !== 'string' || !b64.length || b64.length > 1398104) throw Error('Нужен непустой CSV до 1 МиБ.');
  const bytes = Utilities.base64Decode(b64);
  if (bytes.length > 1048576) throw Error('Файл больше 1 МиБ.');
  const r = financeCsvRequest_('/api/transactions/import.csv?encoding=' + encoding,
    {method: 'post', contentType: 'application/octet-stream', payload: bytes});
  return JSON.parse(r.getContentText('UTF-8'));
}
