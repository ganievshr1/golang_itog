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
    .addItem('Обновить отчёт', 'refreshReport')
    .addItem('Импорт и экспорт CSV', 'showFinanceCsv')
    .addItem('Подключить синхронизацию трат и бюджетов', 'enableExpenseSync')
    .addItem('Сверить удаления бюджетов', 'reviewBudgetDeletes')
    .addItem('Удалить сохранённый бюджет…', 'deleteStoredBudget')
    .addItem('Сверить удаления трат', 'reviewExpenseDeletes')
    .addItem('Выйти', 'signOut')
    .addToUi();
}

function sheet_(name) {
  const book = SpreadsheetApp.getActive();
  return book.getSheetByName(name) || book.insertSheet(name);
}

function header_(sheet, row, labels) {
  const range = sheet.getRange(row, 1, 1, labels.length);
  range.setValues([labels])
    .setBackground('#164e55')
    .setFontColor('white')
    .setFontWeight('bold');

  sheet.setFrozenRows(row);
  sheet.setColumnWidths(1, labels.length, 145);
}

function setupSheets() {
  const transactions = sheet_(SPEND);
  const budgets = sheet_(BUDGET);
  const report = sheet_(REPORT);

  header_(transactions, 1, [
    'Дата', 'Категория', 'Описание', 'Сумма, ₽', 'Отправить', 'Результат'
  ]);
  header_(budgets, 1, [
    'Категория', 'Лимит, ₽', 'Отправить', 'Результат'
  ]);

  const checkbox = SpreadsheetApp.newDataValidation()
    .requireCheckbox()
    .build();

  transactions.getRange('E2:E').setDataValidation(checkbox);
  budgets.getRange('C2:C').setDataValidation(checkbox);

  transactions.getRange('A2:A').setNumberFormat('yyyy-mm-dd');
  transactions.getRange('D2:D').setNumberFormat('0.00');
  budgets.getRange('B2:B').setNumberFormat('0.00');

  transactions.setColumnWidth(6, 310);
  budgets.setColumnWidth(4, 310);

  report.getRange('A1:B1').setValues([['С даты', 'По дату']]);
  if (report.getRange('A2').isBlank()) {
    report.getRange('A2:B2')
      .setNumberFormat('@')
      .setValues([['2026-12-01', '2026-12-31']]);
  }

  report.getRange('A4').setValue('Всего, ₽');
  report.getRange('B4').setNumberFormat('0.00');
  header_(report, 6, ['Категория', 'Траты, ₽', 'Лимит, ₽', 'Выполнено']);
}

function showLogin() {
  const panel = HtmlService.createHtmlOutputFromFile('Login')
    .setTitle('Подключение к Gateway');
  SpreadsheetApp.getUi().showSidebar(panel);
}

function signOut() {
  PropertiesService.getUserProperties().deleteProperty('financeToken');
  SpreadsheetApp.getActive().toast('Вы вышли');
}

function connectAccount(url, email, password, register) {
  const base = String(url).trim().replace(/\/+$/, '');

  if (!/^https:\/\/[a-z\d.-]+(?::\d+)?$/i.test(base)) {
    throw Error('Введите публичный HTTPS-адрес без пути');
  }

  const path = register ? '/auth/register' : '/auth/login';
  const result = request_(
    base, path, 'post', {email: email.trim(), password: password}, ''
  );

  PropertiesService.getUserProperties().setProperties({
    financeBase: base,
    financeToken: result.access_token
  });

  return 'Вход выполнен';
}

function request_(base, path, method, payload, token) {
  const options = {
    method: method,
    muteHttpExceptions: true,
    followRedirects: false,
    headers: token ? {Authorization: 'Bearer ' + token} : {}
  };

  if (payload !== undefined) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(payload);
  }

  const response = UrlFetchApp.fetch(base + path, options);
  const code = response.getResponseCode();

  if (code === 204) return null;
  let result;
  try {
    result = JSON.parse(response.getContentText());
  } catch (_) {
    throw Error('Gateway вернул HTTP ' + code + ' без JSON');
  }

  if (code < 200 || code >= 300) {
    const error = Error('HTTP ' + code + ': ' + (result.error || 'ошибка Gateway'));
    error.httpCode = code;
    throw error;
  }

  return result;
}

function api_(path, method, payload) {
  const properties = PropertiesService.getUserProperties();
  const token = properties.getProperty('financeToken');

  if (!token) {
    throw Error('Откройте меню «Подключение и вход»');
  }

  return request_(
    properties.getProperty('financeBase'), path, method, payload, token
  );
}

function date_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(
      value,
      SpreadsheetApp.getActive().getSpreadsheetTimeZone(),
      'yyyy-MM-dd'
    );
  }

  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw Error('Введите дату ГГГГ-ММ-ДД');
  }

  return text;
}

function kopecks_(value) {
  const rubles = Number(String(value).replace(',', '.'));
  const kopecks = Math.round(rubles * 100);

  if (!Number.isSafeInteger(kopecks) ||
      kopecks <= 0 ||
      Math.abs(rubles * 100 - kopecks) > 0.00001) {
    throw Error('Введите положительную сумму в рублях, максимум два знака');
  }

  return kopecks;
}

function sendActiveRow() {
  const range = SpreadsheetApp.getActiveRange();
  sendRow_(range.getSheet(), range.getRow());
}

function enableAutoSend() {
  const book = SpreadsheetApp.getActive();

  ScriptApp.getProjectTriggers()
    .filter(trigger => trigger.getHandlerFunction() === 'financeEdit')
    .forEach(trigger => ScriptApp.deleteTrigger(trigger));

  ScriptApp.newTrigger('financeEdit')
    .forSpreadsheet(book)
    .onEdit()
    .create();

  book.toast('Отметьте «Отправить» в вашей личной копии');
}

function financeEdit(event) {
  if (event.range.getSheet().getName() === BUDGET && event.range.getColumn() <= 2) budgetEvent_(event, "edit");
  if (event.range.getSheet().getName() === SPEND && event.range.getColumn() <= 4) expenseEvent_(event, "edit");
  const range = event.range;
  const sheet = range.getSheet();
  const name = sheet.getName();

  if (range.getNumRows() !== 1 ||
      range.getNumColumns() !== 1 ||
      range.getRow() < 2 ||
      event.value !== 'TRUE') {
    return;
  }

  const expenseCheckbox = name === SPEND && range.getColumn() === 5;
  const budgetCheckbox = name === BUDGET && range.getColumn() === 3;

  if (!expenseCheckbox && !budgetCheckbox) {
    return;
  }

  const owner = Session.getEffectiveUser().getEmail();
  const editor = event.user && event.user.getEmail();

  if (!editor || editor !== owner) {
    sheet.getRange(range.getRow(), range.getColumn() + 1)
      .setNote('Для этого редактора используйте меню «Отправить выбранную строку».');
    return;
  }

  sendRow_(sheet, range.getRow());
}

function sendRow_(sheet, row) {
  const name = sheet.getName();

  if (row < 2 || ![SPEND, BUDGET].includes(name)) {
    throw Error('Выберите строку ввода');
  }

  const expense = name === SPEND;
  const stateColumn = expense ? 6 : 4;
  const state = sheet.getRange(row, stateColumn);

  const lock = LockService.getDocumentLock();
  lock.waitLock(10000);

  try {
    const previous = String(state.getValue());

    if (/^(Готово|Отправляется|Проверить)/.test(previous)) {
      return;
    }

    const values = sheet.getRange(row, 1, 1, stateColumn - 1).getValues()[0];

    const payload = expense
      ? {
          date: date_(values[0]),
          category: String(values[1]).trim(),
          description: String(values[2]),
          amount: kopecks_(values[3])
        }
      : {
          category: String(values[0]).trim(),
          limit: kopecks_(values[1])
        };

    if (!payload.category) {
      throw Error('Заполните категорию');
    }

    if (!PropertiesService.getUserProperties().getProperty('financeToken')) {
      throw Error('Сначала войдите');
    }

    state.setValue('Отправляется');
    SpreadsheetApp.flush();

    try {
      const path = expense ? '/api/transactions' : '/api/budgets';
      const result = api_(path, 'post', payload);

      state.setValue(expense ? 'Готово · ID ' + result.id : 'Готово');
      sheet.getRange(row, stateColumn - 1).setValue(false);
      if (!expense) {
        try { trackNewBudget_(sheet,row,payload); }
        catch(e) { state.setNote('Лимит сохранён. Повторно подключите синхронизацию. '+e.message); }
      }
      if (expense) {
        try { trackNewExpense_(sheet, row, result); }
        catch (e) { state.setNote('Запись сохранена. Повторно подключите синхронизацию. '+e.message); }
      }
    } catch (error) {
      const prefix = error.httpCode && error.httpCode < 500
        ? 'Ошибка: '
        : 'Проверить по API: ';

      state.setValue(prefix + error.message);
      throw error;
    }
  } finally {
    lock.releaseLock();
  }
}

function refreshReport() {
  reportRefreshFromTabs_();
}

function fillExample() {
  setupSheets();

  const transactions = sheet_(SPEND);
  const budgets = sheet_(BUDGET);

  if (!transactions.getRange('A2:D3').isBlank() ||
      !budgets.getRange('A2:B2').isBlank()) {
    SpreadsheetApp.getActive().toast('В первых строках уже есть данные');
    return;
  }

  transactions.getRange('A2:D3').setValues([
    ['2026-12-01', 'Еда', 'Обед', 250],
    ['2026-12-02', 'Еда', 'Завтрак', 125.5]
  ]);

  budgets.getRange('A2:B2').setValues([['Еда', 1000]]);
}