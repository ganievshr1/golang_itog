# Redis в системе аналитики личных трат

Автор — Шамиль Ганиев.

Ledger хранит транзакции и бюджеты в PostgreSQL. Redis кеширует результаты отчётов и списки бюджетов. Суммы в API передаются в целых копейках.

| Данные | Ключ | Время жизни |
|---|---|---|
| Отчёт пользователя за период | `report:<user_id>:<version>:<from>:<to>` | 30 секунд |
| Список бюджетов пользователя | `budgets:all:<user_id>:<version>` | 20 секунд |

Содержимое ключа — JSON. Идентификатор пользователя берётся из JWT. При записи бюджета или расхода PostgreSQL увеличивает версию данных в той же транзакции. Следующее чтение использует ключ новой версии. Старый ключ удаляется по TTL.

При первом запросе Ledger читает данные из PostgreSQL и записывает результат в Redis. В журнале появляется `cache miss`. При повторном запросе в пределах TTL Ledger использует кеш и пишет `cache hit`.

## Подключение

Ledger использует `github.com/redis/go-redis/v9`. Настройки самостоятельного запуска:

| Переменная | Значение по умолчанию |
|---|---|
| `REDIS_ADDR` | `localhost:6379` |
| `REDIS_DB` | `0` |
| `REDIS_PASSWORD` | Пустое значение |

В Docker Compose сервис Ledger подключается к `redis:6379`. Redis доступен во внутренней сети проекта.

## Проверка в WSL

Из корня проекта:

```bash
make compose-up
docker compose exec -T redis redis-cli PING
docker compose logs --no-color ledger | grep 'подключение к Redis'
python3 scripts/check-redis.py
docker compose logs --no-color --since=2m ledger |
  grep -E '(report|budgets) cache (miss|hit)'
```

Ожидается ответ `PONG`. В журнале должны появиться `report cache miss`, `report cache hit`, `budgets cache miss` и `budgets cache hit`.

Скрипт регистрирует два учебных аккаунта. Пользователь A устанавливает бюджет 1000 ₽ и записывает расход 250 ₽. Пользователь B видит пустые результаты. После изменения бюджета до 1250 ₽ пользователь A сразу получает новый лимит.

## Проверка TTL

Выполните сразу после запуска `scripts/check-redis.py`:

```bash
db=$(docker compose exec -T ledger printenv REDIS_DB)

for mask in 'report:*' 'budgets:all:*'; do
  docker compose exec -T redis redis-cli -n "$db" --scan --pattern "$mask" |
  while IFS= read -r key; do
    printf '%s TTL=' "$key"
    docker compose exec -T redis redis-cli -n "$db" TTL "$key" </dev/null
  done
done
```

Redis показывает оставшееся время в секундах. Сразу после записи у отчёта оно достигает 30 секунд, у бюджета — 20 секунд. Если ключи уже истекли, повторите `python3 scripts/check-redis.py`.

## Полная проверка

```bash
make verify
```

Команда запускает Go-тесты с флагом `-race`, проверяет HTTP API и формирует материалы в каталоге `evidence`.