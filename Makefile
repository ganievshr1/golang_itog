.DEFAULT_GOAL := compose-up
TOOLS = docker compose run --rm --build tools
.PHONY: init compose-up compose-down logs migrate-up migrate-down test build proto verify public
init:
	sh scripts/init-env.sh
compose-up: init
	docker compose up -d --build --wait gateway
compose-down:
	docker compose --profile public down
logs:
	docker compose logs -f gateway auth ledger db
migrate-up: init
	docker compose run --rm --build migrate up
migrate-down:
	docker compose run --rm migrate down
test: compose-up
	$(TOOLS) sh scripts/test.sh
build: init
	docker compose build auth ledger gateway
proto: init
	$(TOOLS) sh scripts/proto.sh
verify: test
	python3 scripts/verify.py --compose
public: compose-up
	docker compose --profile public up -d tunnel
	docker compose logs --tail=35 tunnel
.PHONY: test-redis-faults demo-redis
test-redis-faults:
	@docker info >/dev/null 2>&1 || { echo "Для Testcontainers запустите Docker и включите интеграцию WSL." >&2; exit 1; }
	go -C ledger/tests/resilience test -race -v -count=1 -timeout 6m -run '^TestContainersRedisLifecycle$$' .
demo-redis:
	bash scripts/demo-redis-wsl.sh --step
