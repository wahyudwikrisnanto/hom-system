<?php

/**
 * Class-booking fixtures for `POST /app/v1/orders`, replica database `hom_lt` only.
 * Run after mint.php (it reuses members.csv tokens):
 *
 *   php artisan tinker --execute="require '/fixtures/mint_booking.php';"
 *
 * 1. Generates sessions (schedules:generate) — the restore holds none in the future.
 * 2. Raises every bookable session's seats to LT_QUOTA (default 2000) so a run measures
 *    throughput rather than sell-out. Prod sessions hold ~20 seats; LT_QUOTA=0 keeps them.
 * 3. Writes bookings.csv: token,branch_id,product_id,schedule_id — each (member, session)
 *    pair once, members with a complete profile. Class booking carries no branch rule
 *    (any member books any public session), so sessions come from every branch.
 *    k6 hands each iteration its own row, so no request is refused as already booked.
 */

use App\Models\ClassSchedule;
use App\Models\Product;
use App\Models\User;
use Illuminate\Support\Facades\Artisan;

if (config('database.connections.pgsql.database') !== 'hom_lt') {
    throw new RuntimeException('mint_booking.php only runs against the hom_lt replica database');
}

$dir = '/fixtures';
$quota = (int) (getenv('LT_QUOTA') !== false ? getenv('LT_QUOTA') : 2000);
$perMember = (int) (getenv('LT_PER_MEMBER') ?: 1000);

Artisan::call('schedules:generate');

// App booking: closes 1 h before start, opens 48 h before (gym default). Margin both ends.
$schedules = ClassSchedule::query()
    ->where('status', '<>', 'cancelled')
    ->whereBetween('start_at', [now()->addHours(2), now()->addHours(40)])
    ->get(['id', 'class_id', 'branch_id', 'quota']);

if ($quota > 0) {
    ClassSchedule::query()->whereIn('id', $schedules->pluck('id'))->update(['quota' => $quota, 'max_quota' => $quota]);
}

$products = Product::query()
    ->where('productable_type', 'class')
    ->whereIn('productable_id', $schedules->pluck('class_id')->unique())
    ->pluck('id', 'productable_id');

$bookable = $schedules->filter(fn ($s) => isset($products[$s->class_id]))->values();

$members = array_map('str_getcsv', array_slice(file("$dir/members.csv", FILE_IGNORE_NEW_LINES), 1));
$users = User::query()->with('customer')->whereIn('id', array_column($members, 0))->get()->keyBy('id');

$pairs = [];
$eligible = 0;
foreach ($members as [$userId, $branchId, $code, $token]) {
    $user = $users[(int) $userId] ?? null;
    if ($user === null || $user->status->value !== 'active' || ! $user->customer?->profile_completion_data?->isComplete()) {
        continue;
    }
    $eligible++;
    foreach ($bookable->shuffle()->take($perMember) as $s) {
        $pairs[] = [$token, $s->branch_id, $products[$s->class_id], $s->id];
    }
}

// Shuffled, so neighbouring iterations are different members at different sessions.
shuffle($pairs);
$fh = fopen("$dir/bookings.csv", 'w');
fputcsv($fh, ['token', 'branch_id', 'product_id', 'schedule_id']);
foreach ($pairs as $pair) {
    fputcsv($fh, $pair);
}
fclose($fh);
$rows = count($pairs);

echo "sessions={$schedules->count()} bookable={$bookable->count()} eligible_members={$eligible} pairs={$rows} quota=".($quota ?: 'unchanged')."\n";
