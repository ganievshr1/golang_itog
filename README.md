# Система аналитики личных трат

Автор — Шамиль Ганиев.

Приложение позволяет задавать бюджеты по категориям, записывать расходы, импортировать и экспортировать CSV и формировать отчёты за период. Основной пользовательский интерфейс — Google Таблицы. Для работы с HTTP API также доступны Swagger UI и коллекция Postman.

[Демонстрационная Google Таблица](https://docs.google.com/spreadsheets/d/19cWCn4gCI21kRuVotf6UfrPEdAwJLShpfnllRVgMImM/edit)

[Спецификация OpenAPI](docs/openapi.yaml) · [Инструкция для Google Таблиц](sheets/INSTALL.md) · [Проверка Redis](docs/REDIS.md) · [Сценарии демонстрации](docs/DEMO.md) · [Удаление и сброс отчёта](docs/REPORT-RESET.md)

## Компоненты

| Компонент | Назначение |
|---|---|
| Gateway | HTTP API, проверка JWT, вызовы Auth и Ledger по gRPC |
| Auth | Регистрация, проверка пароля, выдача JWT |
| Ledger | Учёт расходов, контроль бюджетов, отчёты, импорт и экспорт |
| PostgreSQL | Хранение пользователей, бюджетов и расходов |
| Redis | Кеш отчётов на 30 секунд и списков бюджетов на 20 секунд |
| Google Таблицы | Ввод данных, отправка через Apps Script, просмотр отчёта |

## Локальный запуск

Требуются Docker Desktop с интеграцией WSL, Docker Compose v2.20.2 или новее, GNU Make и Python 3. Команды выполняются из корня проекта.

Для нового стенда подготовьте `.env`:

```bash
make init
```

Если приложение уже работает со старым томом PostgreSQL, сохраните его `.env` и пароль базы. При обычном обновлении кода и CSV повторная инициализация не требуется.

```bash
docker compose config --quiet
docker compose up -d --build --wait gateway
docker compose ps -a

base="http://$(docker compose port gateway 8080)"
curl --noproxy '*' -fsS "$base/ping"
echo
curl --noproxy '*' -fsS "$base/ready"
echo

docker compose exec -T redis redis-cli PING
docker compose run --rm migrate status
```

Ожидаемые ответы — `pong`, `ready` и `PONG`. Goose работает как одноразовый контейнер. После успешного применения миграций контейнер `migrate` завершается с кодом 0.

## Конфигурация

| Переменная | Назначение |
|---|---|
| `GATEWAY_HOST_PORT` | Локальный порт Gateway, по умолчанию 8088 |
| `JWT_SECRET` | Секрет подписи JWT, не менее 32 байт |
| `JWT_TTL` | Срок жизни токена, по умолчанию `1h` |
| `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | Параметры PostgreSQL |
| `DATABASE_URL`, `GOOSE_DBSTRING` | Подключение приложений и мигратора к БД |
| `LEDGER_ADDR`, `AUTH_ADDR` | Внутренние gRPC-адреса сервисов |
| `REDIS_ADDR`, `REDIS_DB`, `REDIS_PASSWORD` | Адрес Redis, номер базы и необязательный пароль |
| `REQUEST_TIMEOUT` | Дедлайн запроса Gateway |

Рабочий `.env` с паролями и секретом JWT не публикуется. В репозитории используется `.env.example`.

## HTTP API

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/ping` | Доступность Gateway |
| GET | `/ready` | Готовность зависимостей |
| POST | `/auth/register` | Регистрация |
| POST | `/auth/login` | Получение JWT |
| GET | `/api/budgets` | Список бюджетов пользователя |
| POST | `/api/budgets` | Установка или обновление лимита |
| DELETE | `/api/budgets?category=…&expected_limit=…` | Удаление своего бюджета с проверкой текущего лимита в копейках |
| GET | `/api/transactions` | Список расходов |
| POST | `/api/transactions` | Добавление расхода |
| DELETE | `/api/transactions/{id}` | Удаление своей записи |
| GET | `/api/reports/summary?from=YYYY-MM-DD&to=YYYY-MM-DD` | Сводный отчёт за период |
| POST | `/api/transactions/bulk?workers=4` | Пакетное добавление расходов |
| POST | `/api/transactions/import.csv` | Импорт файла |
| GET | `/api/transactions/export.csv` | CSV для русского Excel |
| GET | `/api/transactions/export.csv?format=api` | Технический CSV |

Для всех путей `/api/` нужен заголовок `Authorization: Bearer <JWT>`. Регистрация, вход, `/ping` и `/ready` доступны без токена.

## Пример вызова API из WSL

```bash
base="http://$(docker compose port gateway 8080)"
email="demo-$(date +%s)@example.test"
password="$(python3 -c 'import secrets; print(secrets.token_urlsafe(18))')"
credentials=$(printf '{"email":"%s","password":"%s"}' "$email" "$password")

curl -fsS -H 'Content-Type: application/json' \
  --data "$credentials" "$base/auth/register" >/dev/null

token=$(curl -fsS -H 'Content-Type: application/json' \
  --data "$credentials" "$base/auth/login" |
  python3 -c 'import sys,json; print(json.load(sys.stdin)["access_token"])')

api() {
  curl -fsS -H "Authorization: Bearer $token" "$@"
}

api -H 'Content-Type: application/json' \
  -d '{"category":"Еда","limit":100000}' \
  "$base/api/budgets"

api "$base/api/budgets"

api -H 'Content-Type: application/json' \
  -d '{"category":"Еда","amount":25000,"description":"Обед","date":"2026-12-01"}' \
  "$base/api/transactions"

api "$base/api/transactions"

api -H 'Content-Type: text/csv' \
  --data-binary @examples/import-excel.csv \
  "$base/api/transactions/import.csv"

api "$base/api/reports/summary?from=2026-12-01&to=2026-12-31"
api "$base/api/transactions/export.csv" -o transactions-excel.csv
api "$base/api/transactions/export.csv?format=api" -o transactions-api.csv
```

В этом примере новый пользователь добавляет обед на 250 ₽ и импортирует четыре расхода на 131 ₽. После одного запуска общий расход равен 381 ₽. При бюджете 1000 ₽ это 38,10%.

## Бюджеты и отчёты

В JSON суммы передаются в целых копейках. Значение `25000` означает 250,00 ₽. Обе границы периода отчёта включительны.

При повторной записи бюджета той же категории у текущего пользователя обновляется лимит. При добавлении расхода проверяется общая сумма расходов категории за всё время. При превышении лимита API возвращает HTTP 409, расход не сохраняется.

Отчёт показывает расходы за выбранный период. Процент рассчитывается от текущего лимита категории. Если лимит не задан, `budget_limit` и `budget_percent` имеют значение `null`.

Для удаления своей операции отправьте `DELETE /api/transactions/{id}` с JWT. Успешный ответ — HTTP 204 без тела. Для отсутствующей или чужой записи приходит HTTP 404. Удаление обновляет версию кеша отчёта.

## CSV для Excel

`GET /api/transactions/export.csv` и `GET /api/transactions/export.csv?format=excel` отдают UTF-8 с BOM, с разделителем `;` и переводами строк CRLF.

```csv
Дата;Категория;Описание;Сумма, ₽
2026-12-02;Еда;Завтрак;45,50
2026-12-01;Еда;Обед;20,00
```

Если Excel открыл всё в одной колонке, выберите «Данные → Из текста/CSV», кодировку UTF-8 и разделитель «точка с запятой».

## Технический CSV

`GET /api/transactions/export.csv?format=api` возвращает UTF-8 без BOM. Разделитель — запятая, сумма — в целых копейках.

```csv
date,category,description,amount_kopecks
2026-12-02,Еда,Завтрак,4550
2026-12-01,Еда,Обед,2000
```

Импорт принимает оба формата. Максимальный размер файла — 1 МиБ. Для старого файла Windows-1251 явно укажите `?encoding=windows-1251`. Ответ содержит `accepted`, `rejected` и `errors`. Индекс ошибки считается с нуля по строкам данных. Заголовок в нумерацию не входит.

Повторный импорт создаёт новые транзакции. Для демонстрации обратной загрузки используйте отдельный учебный аккаунт.

## Локальный Swagger

```bash
python3 tools/swagger \
  --gateway-port "$(docker compose port gateway 8080 | awk -F: 'END{print $NF}')"
```

Откройте [Swagger UI](http://127.0.0.1:8090/docs/). Для защищённых запросов нажмите **Authorize** и вставьте значение `access_token`.

В `POST /api/transactions/import.csv` выберите `application/octet-stream` для загрузки файла или `text/csv` для вставки текста. В `GET /api/transactions/export.csv` выберите `excel`, выполните запрос и нажмите **Download file**. Для скачивания с сохранением BOM используйте тип ответа `application/octet-stream`.

После изменения `docs/openapi.yaml` перезапустите локальный Swagger.

## Google Таблицы

1. Откройте демонстрационную таблицу или сделайте личную копию.
2. Выберите **Личные финансы → Подготовить листы**.
3. Откройте **Подключение и вход**. Укажите публичный HTTPS-адрес Gateway без `/ready` и войдите в учебный аккаунт.
4. Выполните **Проверить Gateway**. Ожидается `HTTP 200 | ready`.
5. На листе бюджетов задайте лимит. На листе трат заполните дату, категорию, описание и сумму в рублях. Отправьте выбранную строку или включите отправку по флажку.
6. На листе **Отчёт** выберите даты и нажмите **Обновить отчёт**.
7. В меню **Личные финансы → Импорт и экспорт CSV** выберите **Траты из API** для выгрузки операций или **Отчёт с листа** для выгрузки аналитики.

Файл отчёта предназначен для просмотра. Для обратной загрузки используйте CSV транзакций. Встроенное меню Google «Файл → Скачать» экспортирует текущий лист по правилам Google.

Для локального Swagger туннель не нужен. Для Google Apps Script нужен публичный HTTPS-адрес, доступный с серверов Google. Подойдёт работающий туннель или развёрнутый Gateway. Для Tailscale Funnel на этом стенде используются команды:

```bash
sudo tailscale funnel status
sudo tailscale funnel --bg --https=443 http://127.0.0.1:8088
```

В проекте также предусмотрен профиль Cloudflare:

```bash
make public
docker compose logs --tail=35 tunnel
```

## Коды ответа

| HTTP | Значение |
|---|---|
| 200 | Чтение или результат импорта |
| 201 | Создан пользователь, сохранён бюджет или расход |
| 204 | Расход удалён |
| 400 | Неверные данные или формат файла |
| 401 | Нет действующего JWT или неверные данные входа |
| 404 | Запись отсутствует либо принадлежит другому пользователю |
| 409 | Превышен бюджет или email уже зарегистрирован |
| 500 | Внутренняя ошибка |
| 503 | Сервис не готов |
| 504 | Истёк срок запроса |

## Проверки

```bash
python3 scripts/check-csv.py
python3 scripts/verify.py --compose
python3 scripts/check-redis.py
make verify
```

`check-csv.py` импортирует четыре операции на 131,00 ₽, проверяет оба формата выгрузки и повторно импортирует файл в другой аккаунт. `verify.py --compose` дополнительно перезапускает Ledger и сверяет записи. Тестовые запуски создают отдельные учебные аккаунты.

`make verify` запускает Go-тесты и интеграционные проверки. Результаты включают `evidence/cover.out` и `evidence/http-checks.txt`.

### Отказ Redis и метрики

Redis ускоряет чтение. Если он не запустился или перестал отвечать, Ledger продолжает работать с PostgreSQL. После ошибки общей для отчётов и бюджетов цепи обращений к Redis даётся пауза. После паузы пробует обратиться только один запрос. Обычные попадания и промахи видны на локальном порту Ledger.

```bash
curl -fsS "http://$(docker compose port ledger 9091)/metrics"
make test-redis-faults
bash scripts/demo-redis-wsl.sh --step
```

[Метрики, режимы кеширования и сценарий демонстрации](docs/REDIS.md). Для Testcontainers нужен Docker и Go на машине запуска. В bulk-импорте worker pool проверяет строки, а принятые расходы и одна новая версия пользователя фиксируются вместе. При отказе БД или отмене до коммита пакет откатывается.

Коллекция для Postman находится в `postman/Finance.postman_collection.json`. Для проверки удаления предусмотрен `scripts/check-delete.py`.

## Основные команды проекта

| Команда | Действие |
|---|---|
| `make init` | Подготовить `.env` |
| `make proto` | Обновить Go-код после изменения protobuf-контрактов |
| `make build` | Собрать образы |
| `make compose-up` | Собрать и запустить стенд |
| `make test` | Запустить Go-тесты |
| `make verify` | Выполнить полную проверку |
| `make logs` | Открыть журналы |
| `make compose-down` | Остановить стенд с сохранением тома PostgreSQL |