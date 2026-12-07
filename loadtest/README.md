# Load test — local prod-replica + k6

Production is one VM (4 vCPU, 7.1 GB RAM, 2 GB swap) running Postgres 16, the Octane
backend (4 Swoole workers, `MAX_REQUESTS=500`), the queue worker, the scheduler and the
Nuxt Nitro server side by side. This folder rebuilds that box locally and drives it with
k6, so capacity numbers mean something without touching production.

Never point these scripts at production or development servers: gate scans write visits,
and the box is shared with the live gates and the Ampaba sync.

## Shape of the replica

| Service        | Image                              | Limit            |
|----------------|------------------------------------|------------------|
| `lt-pgsql`     | postgres:16, `postgres/postgresql.conf` | 3 GB        |
| `lt-backend`   | `gym-backend/Dockerfile` (prod Octane) | 1.5 GB, :18001 |
| `lt-queue`     | same image, `queue:work`           | 384 MB           |
| `lt-scheduler` | same image, `schedule:work`        | 256 MB           |
| `lt-frontend`  | `frontend.Dockerfile` (Nuxt `.output`) | 768 MB, :13000 |
| `lt-redis`, `lt-mailpit` |                          | 256 / 128 MB     |
| `k6`           | grafana/k6                         | CPUs `LT_K6_CPUS` |

All system-under-test services share one cpuset, `LT_SUT_CPUS` (default `0-3`: two
hyper-threaded cores, close to 4 cloud vCPUs), so they fight for CPU the way they do on
the VM. k6 runs on `LT_K6_CPUS` (default `8-11`). Anything else running on the SUT CPUs
(another project's containers, a browser) skews results — stop it, or move the SUT to
idle CPUs with `LT_SUT_CPUS`.

Octane's worker count is `LT_WORKERS` (default 8: prod runs 8 workers on 4 vCPUs, 2 per
CPU). Never leave it on `auto` here: inside a container Swoole counts every host CPU, not
the cpuset, and would start 12. To model a bigger VM raise both, keeping 2 per CPU, e.g.
`LT_SUT_CPUS=0-7 LT_WORKERS=16 make loadtest-up`.

The backend `.env` (`env/backend.env`, from `backend.env.example`) is production-like
(`APP_ENV=production`, debug and Telescope off) with every partner integration empty, so
Ampaba, Firebase and Google calls fail fast instead of leaving the machine.

`postgres/postgresql.conf` is a pgtune guess for a 7 GB box. Replace it with prod's real
values (query in the file header) before trusting capacity numbers.

## First time

```bash
make up                      # dev stack: the dump source is its hom_apps_prod
make loadtest-build          # prod Octane image + Nuxt build (slow once)
make loadtest-db             # copy hom_apps_prod -> hom_lt_base -> hom_lt (~5 GB)
make loadtest-up
make loadtest-fixtures       # 2000 members with app tokens, gate tokens, CMS token
make loadtest-smoke
```

## Runs

| Target               | What                                                             |
|----------------------|------------------------------------------------------------------|
| `loadtest-smoke`     | Regression gate. `LT_RPS` (5) for `LT_DURATION` (2m); fails on any p95 line or >1% errors |
| `loadtest-day`       | Busiest-day replay: 96 buckets × `LT_BUCKET_SECONDS` (75 s = 2 h) at real rate × `LT_SCALE`, `LT_BURST_X` (4×) bursts at 10:00 and 20:00. `LT_FROM_BUCKET`/`LT_TO_BUCKET` slice it (e.g. 24–48 = 06:00–12:00) |
| `loadtest-capacity`  | Total rate stepped through `LT_STEPS` × peak (1,2,4,6,8,12,16,24,32), `LT_HOLD` (3m) each; aborts when a line breaks (`LT_NO_ABORT=1` to keep going) |
| `loadtest-soak`      | Peak rate × `LT_SCALE` for `LT_DURATION` (4h). Watch memory, not latency |
| `loadtest-booking-concurrency` | Correctness, not speed: 200 members sell out a session, 40 members tapping 5× each, baskets locking two sessions in opposite order. Asserts exact quota and booking rows in SQL; needs `loadtest-booking-fixtures`; rerunnable (picks unbooked sessions) |

While a run goes the dashboard is at http://localhost:5665. Each run leaves in `results/`:
`<run>-<stamp>.html` (dashboard export), `.json` (k6 summary), `-docker.csv` (container
CPU/memory every 5 s), `-pg.csv` (Postgres connections by state).

After a run: `make loadtest-pgstat` lists the top queries by total time; EXPLAIN any seq
scan on a growing table. `make loadtest-reset` restores `hom_lt` from the snapshot (runs
write visits, tokens, jobs) — then `make loadtest-fixtures` again, tokens live in the db.

## Traffic model

- **Volume** — `profile/busiest-day.json`: prod request count on 2026-12-02 in 15-minute
  buckets, read off the chart. Peak 8.1k / 15 min at 10:00 ≈ 9 req/s; evening 7.6k at
  20:00; ~320k for the day.
- **Split** — `MIX` in `lib/config.js` (app 75%, CMS 15%, gate 10%) until
  `profile/mix.json` (`{"share": {"app": .., "cms": .., "gate": ..}}`) is measured.
  The prod restore of 2026-12-02 has almost no `visits` rows, so gate check-in barely runs
  in prod today: the gate share models the load it will add, not what the chart shows.
- **Endpoints** — weights in `scenarios/app.js` and `scenarios/cms.js`; one request per
  k6 iteration so arrival rate = request rate. CMS goes through the Nitro `/api` proxy.

## Known limits

- App login (bcrypt) is not exercised: members sign in rarely and the scripts use minted
  tokens.
- Gate verify is behind `throttle:120,1` keyed on the authenticated partner, and every
  branch signs in as the same `gate-bridge` partner, so the limit is 120 scans/min across
  all branches together. Runs at peak rates will show 429s on the gate — that is a real
  production constraint, not a test artefact.
