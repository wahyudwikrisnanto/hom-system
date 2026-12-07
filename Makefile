UID := $(shell id -u)
GID := $(shell id -g)
export UID
export GID

DC := docker compose

.DEFAULT_GOAL := help

help: ## Show available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

init: ## Init/update git submodules
	git submodule update --init --recursive

build: ## Build images
	$(DC) build

up: ## Start the local stack
	$(DC) up -d

dev-be: ## Run the backend natively (php artisan serve on :8000) — stateful services still need `make up`
	cd gym-backend && php artisan serve --port=8000

dev-fe: ## Run the frontend natively (yarn dev on :3000)
	cd gym-frontend && yarn dev

up-workers: ## Start the stack including the scheduler
	$(DC) --profile workers up -d

down: ## Stop the stack
	$(DC) down

destroy: ## Stop the stack and drop volumes (db data is lost)
	$(DC) down -v

restart: down up ## Restart the stack

ps: ## Show container status
	$(DC) ps

logs: ## Tail logs of all services
	$(DC) logs -f --tail=100

logs-backend: ## Tail backend logs
	$(DC) logs -f --tail=100 backend

logs-queue: ## Tail queue worker logs
	$(DC) logs -f --tail=100 queue

logs-frontend: ## Tail frontend logs
	$(DC) logs -f --tail=100 frontend

logs-minio: ## Tail minio logs
	$(DC) logs -f --tail=100 minio

logs-automation: ## Tail automation (Vite sandbox) logs
	$(DC) logs -f --tail=100 automation

logs-runner: ## Tail the panel's run queue worker
	$(DC) logs -f cypress-runner

sh: ## Shell into the backend container
	$(DC) exec backend bash

sh-frontend: ## Shell into the frontend container
	$(DC) exec frontend bash

yarn: ## Run yarn in the frontend, e.g. make yarn cmd="add foo"
	$(DC) exec frontend yarn $(cmd)

sh-automation: ## Shell into the automation container
	$(DC) exec automation bash

npm: ## Run npm in automation, e.g. make npm cmd="install foo"
	$(DC) exec automation npm $(cmd)

# The panel has its own base URL, so it is not part of this run — see cypress-panel.
cypress: ## Run the system E2E suites (backend + frontend) and record the run
	$(DC) --profile automation run --rm cypress run --spec "cypress/e2e/{backend,frontend}/**/*.cy.ts" $(cmd)

cypress-frontend: ## Drive the Nuxt admin only (cypress/e2e/frontend)
	$(DC) --profile automation run --rm cypress run --spec "cypress/e2e/frontend/**/*.cy.ts" $(cmd)

cypress-backend: ## Drive the CMS API only (cypress/e2e/backend)
	$(DC) --profile automation run --rm cypress run --spec "cypress/e2e/backend/**/*.cy.ts" $(cmd)

# Against the panel's test instance and data directory, so spec data and these
# runs never land in the real automation/data.
cypress-panel: ## Smoke the control panel itself (automation-test, automation/data/test)
	$(DC) --profile automation up -d --wait automation-test
	$(DC) --profile automation run --rm -e CYPRESS_BASE_URL=http://automation-test:5173 \
	  -e AUTOMATION_DATA_DIR=/app/data/test \
	  cypress run --spec "cypress/e2e/panel/**/*.cy.ts" $(cmd)

cases_kind = $(if $(tag),tag,$(if $(suite),suite,module))
cypress-cases: ## Queue the panel's published cases (module=..., tag=... or suite=...) for the runner
	@curl -sf -X POST http://localhost:5173/api/run-requests -H 'Content-Type: application/json' \
	  -d '{"kind":"$(cases_kind)","$(cases_kind)":"$(or $(tag),$(suite),$(module))","environmentId":"$(or $(env),local-admin)","trigger":"cli"}' && echo

automation-migrate: ## Sync the automation schema and the environments
	$(DC) exec automation npm run db:migrate

sql-automation: ## Query the panel's SQLite data, e.g. make sql-automation q="SELECT key, title FROM test_cases"
	$(DC) exec automation node server/sql.js "$(q)"

# On the host, not in Docker: it runs the `claude` CLI you are logged in to.
agent: ## Run the host agent: triage, work sessions, the test case and task assistants (Node 20+, claude CLI, Chrome)
	node automation/agent/host.mjs

automation-check: ## Format, lint and build the automation repo in its container
	$(DC) exec automation npm run check

# On the host, not in Docker: the bridge must sit on the gate devices' LAN (Go 1.22+).
gate-bridge-build: ## Build the gate bridge binary into gate-bridge/gate_bridge
	cd gate-bridge && go vet ./... && go build -trimpath -ldflags "-s -w" -o gate_bridge .

# `go run` builds into a temp dir, so the credentials file is pinned inside gate-bridge/
# (gitignored *.cred) instead of next to the binary.
GATE_BRIDGE_ARGS = -b $(b) -env local $(if $(u),-u $(u)) -credentials local-branch-$(b).cred

gate-bridge-login: ## Sign the local gate bridge in once (account from `make artisan cmd="gate:credentials"`), e.g. make gate-bridge-login b=2
	cd gate-bridge && go run . $(GATE_BRIDGE_ARGS) -login

gate-bridge: ## Run the gate bridge on :8081 against the local backend (u= overrides base URL), e.g. make gate-bridge b=2
	cd gate-bridge && go run . $(GATE_BRIDGE_ARGS)

gate-bridge-test: ## Vet and test the gate bridge
	cd gate-bridge && go vet ./... && go test -race ./...

psql: ## Open psql on the local database
	$(DC) exec pgsql psql -U hom -d hom

redis-cli: ## Open redis-cli
	$(DC) exec redis redis-cli

artisan: ## Run artisan, e.g. make artisan cmd="route:list"
	$(DC) exec backend php artisan $(cmd)

migrate: ## Run migrations
	$(DC) exec backend php artisan migrate

# DatabaseSeeder starts with AmpabaSeeder + `ampaba:sync --only=branch`, which call the partner
# API and fail without credentials. These are the seeders that run offline.
LOCAL_SEEDERS := RoleSeeder PermissionSeeder SettingSeeder BranchSeeder QuestionnaireSeeder \
	UserSeeder BannerSeeder SkillSeeder PersonalTrainerSeeder ClassCategorySeeder \
	InstructorSeeder ClassModelSeeder ToolSeeder MuscleSeeder ExerciseSeeder \
	ClassScheduleSeeder MembershipSeeder ProductSeeder PaymentMethodSeeder

seed: ## Seed local data (skips the Ampaba seeders, which need partner API access)
	@for s in $(LOCAL_SEEDERS); do \
		echo "==> $$s"; \
		$(DC) exec -T backend php artisan db:seed --force --class=$$s || exit 1; \
	done

# `migrate:fresh` only drops tables in the search_path (config/database.php pins it to
# "public"), so the ampaba schema survives and its create-table migration then fails.
# Drop it explicitly first.
fresh: ## Wipe the database, re-run migrations, then seed
	$(DC) exec -T pgsql psql -U hom -d hom -c 'DROP SCHEMA IF EXISTS ampaba CASCADE'
	$(DC) exec backend php artisan migrate:fresh --force
	@$(MAKE) --no-print-directory seed

composer: ## Run composer, e.g. make composer cmd="require foo/bar"
	$(DC) exec backend composer $(cmd)

test: ## Run the backend test suite
	$(DC) exec backend php artisan test

# --- Load test: local prod-replica + k6 (loadtest/README.md) -------------------------
LT := docker compose -f loadtest/compose.yml
LT_SUT := lt-backend lt-queue lt-scheduler lt-frontend
LT_VARS := LT_RPS LT_DURATION LT_SCALE LT_BUCKET_SECONDS LT_FROM_BUCKET LT_TO_BUCKET LT_BURST_X LT_STEPS LT_HOLD LT_NO_ABORT LT_PATH LT_P95 LT_OFFSET LT_MIX LT_CONSUMER LT_PAGES

loadtest-env: ## Create loadtest/env/backend.env with a fresh APP_KEY (once)
	@test -f loadtest/env/backend.env || { \
	  sed "s|^APP_KEY=.*|APP_KEY=base64:$$(head -c32 /dev/urandom | base64)|" loadtest/env/backend.env.example > loadtest/env/backend.env; \
	  echo "wrote loadtest/env/backend.env"; }

loadtest-build: loadtest-env ## Build the replica images (prod Octane backend, Nuxt .output)
	$(LT) build

loadtest-db: ## Copy dev hom_apps_prod into the replica as hom_lt_base (needs `make up`), then reset
	$(LT) up -d --wait lt-pgsql lt-redis
	$(LT) stop $(LT_SUT)
	$(LT) exec -T lt-pgsql psql -U hom -d postgres -c "DROP DATABASE IF EXISTS hom_lt WITH (FORCE)" -c "DROP DATABASE IF EXISTS hom_lt_base WITH (FORCE)" -c "CREATE DATABASE hom_lt_base"
	$(DC) exec -T pgsql pg_dump -U hom -d hom_apps_prod --no-owner --no-acl \
	  | grep -v '^SET transaction_timeout' \
	  | $(LT) exec -T lt-pgsql psql -q -U hom -d hom_lt_base -v ON_ERROR_STOP=1 >/dev/null
	$(LT) exec -T lt-pgsql psql -U hom -d hom_lt_base -c "VACUUM ANALYZE"
	$(MAKE) loadtest-reset

loadtest-reset: ## Recreate hom_lt from the hom_lt_base snapshot, undoing what runs wrote
	$(LT) stop $(LT_SUT)
	$(LT) exec -T lt-pgsql psql -U hom -d postgres -c "DROP DATABASE IF EXISTS hom_lt WITH (FORCE)" -c "CREATE DATABASE hom_lt TEMPLATE hom_lt_base"
	$(LT) exec -T lt-pgsql psql -U hom -d hom_lt -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"
	$(LT) exec -T lt-redis redis-cli FLUSHALL

loadtest-up: loadtest-env ## Start the replica (cpuset LT_SUT_CPUS, default 0-3)
	$(LT) up -d --wait

loadtest-fixtures: ## Mint member, gate and CMS tokens into loadtest/fixtures/*.csv (LT_MEMBERS=2000)
	$(LT) run --rm --no-deps -v $(CURDIR)/loadtest/fixtures:/fixtures -e LT_MEMBERS=$(or $(LT_MEMBERS),2000) \
	  lt-backend php artisan tinker --execute="require '/fixtures/mint.php';"

loadtest-smoke: ## k6 regression gate: low fixed load, per-endpoint p95 lines (LT_RPS=5 LT_DURATION=2m)
	@$(MAKE) --no-print-directory loadtest-run-smoke
loadtest-day: ## k6 busiest-day replay, 24h compressed to 2h + peak bursts (LT_SCALE=1 LT_BUCKET_SECONDS=75)
	@$(MAKE) --no-print-directory loadtest-run-day
loadtest-capacity: ## k6 capacity ceiling, steps of busiest-day peak until a line breaks (LT_STEPS=1,2,4,...)
	@$(MAKE) --no-print-directory loadtest-run-capacity
loadtest-soak: ## k6 soak at busiest-day peak rate for hours, watch memory (LT_DURATION=4h)
	@$(MAKE) --no-print-directory loadtest-run-soak
loadtest-endpoint: ## k6 max req/s of one app endpoint (LT_PATH=/app/v1/orders LT_STEPS=10,20,.. LT_HOLD=1m LT_P95=1000)
	@$(MAKE) --no-print-directory loadtest-run-endpoint
loadtest-booking-fixtures: ## Generate sessions, raise seats (LT_QUOTA=2000), write member x session pairs for booking
	$(LT) run --rm --no-deps -v $(CURDIR)/loadtest/fixtures:/fixtures -e LT_QUOTA=$(or $(LT_QUOTA),2000) \
	  lt-backend php artisan tinker --execute="require '/fixtures/mint_booking.php';"
loadtest-booking: ## k6 max req/s of class booking, POST app/v1/orders (LT_STEPS=5,10,.. LT_HOLD=40s LT_P95=1000)
	@$(MAKE) --no-print-directory loadtest-run-booking

# Dashboard on http://localhost:5665 while it runs; HTML + JSON + stats CSV in loadtest/results/.
loadtest-run-%:
	@stamp=$$(date +%Y%m%d-%H%M%S); \
	loadtest/stat.sh $*-$$stamp & spid=$$!; \
	trap "kill $$spid 2>/dev/null" EXIT; \
	$(LT) --profile k6 run --rm --service-ports \
	  -e K6_WEB_DASHBOARD_EXPORT=results/$*-$$stamp.html -e LT_STAMP=$$stamp \
	  $(foreach v,$(LT_VARS),$(if $($(v)),-e '$(v)=$($(v))')) \
	  k6 run runs/$*.js

loadtest-booking-concurrency: ## Class booking correctness: many members at once must never double-book or pass quota (replica only)
	@loadtest/booking-concurrency.sh

loadtest-pgstat: ## Top 20 replica queries by total time since the last reset
	$(LT) exec -T lt-pgsql psql -U hom -d hom_lt -c "SELECT calls, round(total_exec_time) AS total_ms, round(mean_exec_time::numeric, 2) AS mean_ms, rows, left(regexp_replace(query, '\s+', ' ', 'g'), 140) AS query FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid WHERE d.datname = 'hom_lt' ORDER BY total_exec_time DESC LIMIT 20"

loadtest-down: ## Stop the replica (keeps its database volume)
	$(LT) --profile k6 down

.PHONY: help init build up dev-be dev-fe up-workers down destroy restart ps logs logs-backend logs-queue logs-frontend logs-minio logs-automation logs-runner sh sh-frontend sh-automation yarn npm cypress cypress-frontend cypress-backend cypress-panel cypress-cases automation-migrate sql-automation agent automation-check gate-bridge-build gate-bridge-login gate-bridge gate-bridge-test psql redis-cli artisan migrate seed fresh composer test loadtest-env loadtest-build loadtest-db loadtest-reset loadtest-up loadtest-fixtures loadtest-smoke loadtest-day loadtest-capacity loadtest-soak loadtest-endpoint loadtest-booking-fixtures loadtest-booking loadtest-booking-concurrency loadtest-pgstat loadtest-down
