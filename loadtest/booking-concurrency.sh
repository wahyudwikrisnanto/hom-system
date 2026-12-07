#!/usr/bin/env bash
# Class-booking correctness under concurrency (see runs/booking-concurrency.js).
# Picks four fresh sessions, sets their seats, runs k6 against the replica,
# then reads quota and booking rows back from SQL. Exits non-zero on any violation.
# Replica only: it writes bookings and edits seats in hom_lt. Needs make loadtest-up,
# loadtest-fixtures and loadtest-booking-fixtures first.
set -uo pipefail
cd "$(dirname "$0")/.."

LT="docker compose -f loadtest/compose.yml"
Q=${LT_Q:-10}
QC=${LT_QC:-8}
sql() { $LT exec -T lt-pgsql psql -U hom -d hom_lt -tAc "$1"; }

# Fresh sessions, so a rerun never meets last run's bookings: a class with two upcoming
# unbooked sessions for the opposite-order scenario, and two more unbooked sessions (any
# class) for the sell-out and the repeated taps. An order names its class's product, so
# each scenario carries its own branch and product.
UNBOOKED="select cs.id, cs.class_id, cs.branch_id from class_schedules cs
  where cs.status <> 'cancelled'
    and cs.start_at between now() + interval '3 hours' and now() + interval '38 hours'
    and not exists (select 1 from order_item_schedules ois where ois.schedulable_id = cs.id)"
pair=$(sql "select min(id) || ',' || max(id) || '|' || class_id || '|' || branch_id
  from ($UNBOOKED) u group by class_id, branch_id having count(*) >= 2 limit 1")
[ -n "$pair" ] || { echo "no class with two unbooked sessions: run make loadtest-booking-fixtures"; exit 2; }
IFS='|' read -r IDS3 CLASS3 BRANCH3 <<<"$pair"
IFS=',' read -r S3 S4 <<<"$IDS3"
single=$(sql "select id || '|' || class_id || '|' || branch_id from ($UNBOOKED) u
  where id not in ($S3,$S4) order by id limit 2")
[ "$(echo "$single" | wc -l)" -eq 2 ] || { echo "need two more unbooked sessions: run make loadtest-booking-fixtures"; exit 2; }
IFS='|' read -r S1 CLASS1 BRANCH1 <<<"$(echo "$single" | sed -n 1p)"
IFS='|' read -r S2 CLASS2 BRANCH2 <<<"$(echo "$single" | sed -n 2p)"
product() { sql "select id from products where productable_type = 'class' and productable_id = $1 limit 1"; }
PRODUCT1=$(product $CLASS1); PRODUCT2=$(product $CLASS2); PRODUCT3=$(product $CLASS3)
echo "sellout=$S1 taps=$S2 opposite=$S3,$S4 seats=$Q/$Q/$QC/$QC"

sql "update class_schedules set quota = $Q,  max_quota = $Q  where id in ($S1,$S2)" >/dev/null
sql "update class_schedules set quota = $QC, max_quota = $QC where id in ($S3,$S4)" >/dev/null

$LT --profile k6 run --rm \
  -e LT_SESSION_1=$S1 -e LT_SESSION_2=$S2 -e LT_SESSION_3=$S3 -e LT_SESSION_4=$S4 \
  -e LT_BRANCH_1=$BRANCH1 -e LT_BRANCH_2=$BRANCH2 -e LT_BRANCH_3=$BRANCH3 \
  -e LT_PRODUCT_1=$PRODUCT1 -e LT_PRODUCT_2=$PRODUCT2 -e LT_PRODUCT_3=$PRODUCT3 \
  -e LT_Q=$Q -e LT_QC=$QC \
  k6 run runs/booking-concurrency.js
k6_status=$?

fail=0
check() { # label expected actual
  if [ "$2" = "$3" ]; then echo "  ok    $1 = $3"; else echo "  FAIL  $1: expected $2, got $3"; fail=1; fi
}
echo "SQL check:"
for pair in "$S1:$Q" "$S2:$Q" "$S3:$QC" "$S4:$QC"; do
  id=${pair%%:*}; seats=${pair##*:}
  check "session $id quota left" 0 "$(sql "select quota from class_schedules where id = $id")"
  check "session $id booking rows" "$seats" "$(sql "select count(*) from order_item_schedules where schedulable_id = $id")"
  check "session $id distinct members" "$seats" "$(sql "select count(distinct o.user_id) from order_item_schedules ois join order_items oi on oi.id = ois.order_item_id join orders o on o.id = oi.order_id where ois.schedulable_id = $id")"
done
check "negative quotas on these sessions" 0 "$(sql "select count(*) from class_schedules where id in ($S1,$S2,$S3,$S4) and quota < 0")"
check "members booked twice on one session" 0 "$(sql "select count(*) from (select o.user_id, ois.schedulable_id from order_item_schedules ois join order_items oi on oi.id = ois.order_item_id join orders o on o.id = oi.order_id where ois.schedulable_id in ($S1,$S2,$S3,$S4) group by 1,2 having count(*) > 1) x")"

[ $k6_status -eq 0 ] || { echo "k6 thresholds failed (exit $k6_status)"; fail=1; }
[ $fail -eq 0 ] && echo "PASS: no double booking, no over-quota" || echo "FAILED"
exit $fail
