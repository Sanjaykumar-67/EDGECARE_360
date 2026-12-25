$ErrorActionPreference = 'Stop'

$apiTargets = @(
    @{ Name = 'Cloud API'; BaseUrl = 'http://localhost:5173/cloud' },
    @{ Name = 'Hospital A edge'; BaseUrl = 'http://localhost:5173/hospital-a' },
    @{ Name = 'Hospital B edge'; BaseUrl = 'http://localhost:5173/hospital-b' },
    @{ Name = 'Hospital C edge'; BaseUrl = 'http://localhost:5173/hospital-c' }
)

foreach ($target in $apiTargets) {
    $liveness = Invoke-RestMethod "$($target.BaseUrl)/health"
    if ($liveness.status -ne 'ok') {
        throw "$($target.Name) liveness check failed."
    }

    $readiness = Invoke-RestMethod "$($target.BaseUrl)/api/v1/health"
    if ($readiness.status -ne 'ok' -or $readiness.dependencies.database.status -ne 'connected') {
        throw "$($target.Name) readiness or database check failed."
    }
    Write-Host "PASS $($target.Name): $($readiness.role), database connected"
}

$dbServices = @('cloud-db', 'hospital-a-db', 'hospital-b-db', 'hospital-c-db')
$databaseIdentities = @()
foreach ($service in $dbServices) {
    $identity = docker compose exec -T $service sh -lc 'PGPASSWORD="$APP_DB_PASSWORD" psql -U "$APP_DB_USER" -d "$POSTGRES_DB" -At -c "SELECT current_database() || chr(124) || current_user"'
    if ($LASTEXITCODE -ne 0) {
        throw "$service application role could not connect to its database. $identity"
    }
    $identity = $identity.Trim()
    $databaseIdentities += $identity
    Write-Host "PASS ${service}: $identity"
}
if (@($databaseIdentities | Select-Object -Unique).Count -ne 4) {
    throw 'Cloud and hospital application roles did not reach four distinct database/user identities.'
}
Write-Host 'PASS all four databases and application roles are distinct'

docker compose exec -T hospital-a-edge node -e "require('dns').lookup('hospital-b-db',(error)=>process.exit(error ? 0 : 1))"
if ($LASTEXITCODE -ne 0) {
    throw 'Hospital A edge unexpectedly resolved Hospital B database on its network.'
}
Write-Host 'PASS Hospital A edge cannot resolve Hospital B database service'

docker compose stop hospital-a-edge
if ($LASTEXITCODE -ne 0) { throw 'Could not stop Hospital A edge for isolation test.' }
try {
    foreach ($url in @('http://localhost:5173/hospital-b/api/v1/health', 'http://localhost:5173/hospital-c/api/v1/health')) {
        $health = Invoke-RestMethod $url
        if ($health.status -ne 'ok') { throw "Surviving edge failed readiness: $url" }
    }
    Write-Host 'PASS Hospitals B and C remain healthy with Hospital A edge stopped'
}
finally {
    docker compose start hospital-a-edge
    if ($LASTEXITCODE -ne 0) { throw 'Could not restart Hospital A edge after isolation test.' }
}

Write-Host 'Phase 1 Compose checks passed.'
