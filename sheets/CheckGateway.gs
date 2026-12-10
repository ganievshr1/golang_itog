function gatewayBaseForForm() {
  const saved = PropertiesService.getUserProperties()
    .getProperty('financeBase');

  return (saved || 'https://victus2211-1.tail7732a8.ts.net')
    .replace(/\/+$/, '');
}

function checkGateway() {
  const url = gatewayBaseForForm() + '/ready';
  let response;

  try {
    response = UrlFetchApp.fetch(url, {
      method: 'get',
      followRedirects: false,
      muteHttpExceptions: true
    });
  } catch (error) {
    throw new Error(
      'Google не получил ответ от ' + url + '. ' + error.message
    );
  }

  const code = response.getResponseCode();
  const body = response.getContentText().trim();

  if (code !== 200 || body !== 'ready') {
    throw new Error(
      'Gateway ' + url + ': HTTP ' + code + ', ожидался ответ ready.'
    );
  }

  const message = 'HTTP 200 | ready';
  console.log(message);
  SpreadsheetApp.getActiveSpreadsheet().toast(message, 'Gateway');

  return message;
}