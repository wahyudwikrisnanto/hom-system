#!/usr/bin/env bash
# Samples the replica every LT_STAT_EVERY seconds (default 5) while a run is going:
#   results/<name>-docker.csv  container CPU % and memory
#   results/<name>-pg.csv      Postgres connections by state, plus database size
# Stop with Ctrl-C (or `make loadtest-*` stops it when k6 exits).
set -u
name=${1:-run}
every=${LT_STAT_EVERY:-5}
dir="$(cd "$(dirname "$0")" && pwd)/results"
mkdir -p "$dir"
dcsv="$dir/${name}-docker.csv"
pcsv="$dir/${name}-pg.csv"
echo "ts,container,cpu_pct,mem_used,mem_pct" > "$dcsv"
echo "ts,active,idle,idle_in_tx,total,db_size_mb" > "$pcsv"
while :; do
  ts=$(date -Iseconds)
  docker stats --no-stream --format '{{.Name}},{{.CPUPerc}},{{.MemUsage}},{{.MemPerc}}' \
    $(docker ps --filter name=hom-lt- --format '{{.Names}}' | grep -v k6) 2>/dev/null |
    sed -e 's/%//g' -e 's| / [^,]*||' -e "s/^/$ts,/" >> "$dcsv"
  docker exec hom-lt-pgsql psql -U hom -d hom_lt -Atc "
    SELECT count(*) FILTER (WHERE state='active'), count(*) FILTER (WHERE state='idle'),
           count(*) FILTER (WHERE state LIKE 'idle in transaction%'), count(*),
           pg_database_size('hom_lt')/1048576
    FROM pg_stat_activity WHERE datname='hom_lt'" 2>/dev/null |
    tr '|' ',' | sed "s/^/$ts,/" >> "$pcsv"
  sleep "$every"
done
