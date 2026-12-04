<?php

/**
 * Load-test fixtures, run inside the replica's backend container against `hom_lt` only:
 *
 *   php artisan tinker --execute="require '/fixtures/mint.php';"
 *
 * Writes three CSVs next to this file (gitignored), read by k6 through SharedArray:
 *   members.csv  user_id,branch_id,code,token   app token per member + membership QR code
 *   gate.csv     branch_id,token                 one gate token per branch (ability gate)
 *   cms.csv      admin_id,token                  CMS token for the load-test admin
 *
 * Also generates upcoming class sessions (schedules:generate): the restore holds none in
 * the future, and the app's class-schedule list reads from today on, so without them it
 * would be measured answering an empty page.
 *
 * Re-runnable: tokens named `loadtest*` are replaced; session generation skips what exists.
 */

use App\Models\Admin;
use App\Models\Partner;
use App\Models\User;
use App\Models\UserProductActive;
use App\Services\Branch\GateAuthService;
use Illuminate\Support\Facades\DB;

if (config('database.connections.pgsql.database') !== 'hom_lt') {
    throw new RuntimeException('mint.php only runs against the hom_lt replica database');
}

Illuminate\Support\Facades\Artisan::call('schedules:generate');

$dir = '/fixtures';
$limit = (int) (getenv('LT_MEMBERS') ?: 2000);
$adminEmail = getenv('LT_CMS_EMAIL') ?: 'tester@mail.com';

$csv = function (string $file, array $header, iterable $rows) use ($dir): int {
    $fh = fopen("$dir/$file", 'w');
    fputcsv($fh, $header);
    $n = 0;
    foreach ($rows as $row) {
        fputcsv($fh, $row);
        $n++;
    }
    fclose($fh);

    return $n;
};

// Members holding a live membership: the people who open the app and scan at the gate.
$picked = UserProductActive::query()
    ->onlyMemberships()
    ->where('status', 'active')
    ->whereNotNull('user_id')
    ->whereNotNull('home_branch_id')
    ->whereHas('user')
    ->select(['id', 'user_id', 'home_branch_id', 'code', 'external_id'])
    ->inRandomOrder()
    ->limit($limit * 2)
    ->get()
    ->unique('user_id')
    ->take($limit);

DB::table('personal_access_tokens')
    ->where('tokenable_type', (new User)->getMorphClass())
    ->where('name', 'loadtest')
    ->delete();

$users = User::query()->whereIn('id', $picked->pluck('user_id'))->get()->keyBy('id');
$members = $picked->map(fn (UserProductActive $upa) => [
    $upa->user_id,
    $upa->home_branch_id,
    $upa->external_id ?: $upa->code,
    $users[$upa->user_id]->createToken('loadtest')->plainTextToken,
]);
$nMembers = $csv('members.csv', ['user_id', 'branch_id', 'code', 'token'], $members);

// Gate: the shared bridge partner, one token per branch like each front-desk PC holds.
$partner = Partner::query()->gate()->where('username', GateAuthService::USERNAME)->first();
if ($partner === null) {
    app(GateAuthService::class)->resetCredentials();
    $partner = Partner::query()->gate()->where('username', GateAuthService::USERNAME)->firstOrFail();
}
$gate = $picked->pluck('home_branch_id')->filter()->unique()->values()->map(function (int $branchId) use ($partner) {
    $name = "gate:branch-{$branchId}";
    $partner->tokens()->where('name', $name)->delete();

    return [$branchId, $partner->createToken($name, [GateAuthService::ABILITY], now()->addDays(7))->plainTextToken];
});
$nGate = $csv('gate.csv', ['branch_id', 'token'], $gate);

// CMS: one admin, many browser tabs. Default is the standing approval-tester account.
$admin = Admin::query()->where('email', $adminEmail)->firstOrFail();
$admin->tokens()->where('name', 'loadtest')->delete();
$csv('cms.csv', ['admin_id', 'token'], [[$admin->id, $admin->createToken('loadtest')->plainTextToken]]);

echo "members={$nMembers} gate_branches={$nGate} cms_admin={$admin->email}\n";
