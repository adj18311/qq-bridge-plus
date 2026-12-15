# Client-only offline dependency preparation; host peers are explicitly ignored.
# This installer does not start services.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$CachePath,
    [Parameter(Mandatory = $true)][string]$WorkDirectory
)
$ErrorActionPreference = 'Stop'
function IsAbsoluteWindowsPath([string]$Path) { return $Path -match '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+(?:[\\/]|$))' }
if (-not (IsAbsoluteWindowsPath $CachePath) -or -not (IsAbsoluteWindowsPath $WorkDirectory)) { throw 'CachePath and WorkDirectory must be absolute paths.' }
function FullPath([string]$Path) { [IO.Path]::GetFullPath($Path).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar) }
function Overlap([string]$A, [string]$B) {
    $a = (FullPath $A) + [IO.Path]::DirectorySeparatorChar
    $b = (FullPath $B) + [IO.Path]::DirectorySeparatorChar
    return $a.StartsWith($b, [StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a, [StringComparison]::OrdinalIgnoreCase)
}
$app = FullPath (Join-Path $PSScriptRoot '..')
$cache = FullPath $CachePath
$work = FullPath $WorkDirectory
foreach ($name in @('package.json', 'package-lock.json', 'scripts/patch-snowluma-sdk.mjs')) {
    if (-not (Test-Path -LiteralPath (Join-Path $app $name) -PathType Leaf)) { throw "Missing required file: $name" }
}
if (Test-Path -LiteralPath (Join-Path $app 'node_modules')) { throw 'Refusing to run: node_modules already exists.' }
if (-not (Test-Path -LiteralPath $cache -PathType Container)) { throw 'CachePath must be an existing directory.' }
if (Test-Path -LiteralPath $work) { throw 'WorkDirectory must not already exist.' }
if ((Overlap $app $cache) -or (Overlap $app $work) -or (Overlap $cache $work)) { throw 'App, cache, and work directories must be separate and non-overlapping.' }
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$npm = (Get-Command npm.cmd -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$lock = Join-Path $app 'package-lock.json'
$before = (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash
New-Item -ItemType Directory -Path $work -ErrorAction Stop | Out-Null
$tmp = Join-Path $work 'tmp'
New-Item -ItemType Directory -Path $tmp -ErrorAction Stop | Out-Null
$userConfig = Join-Path $work 'user.npmrc'
$globalConfig = Join-Path $work 'global.npmrc'
[IO.File]::WriteAllText($userConfig, '')
[IO.File]::WriteAllText($globalConfig, '')
$saved = @{}
Get-ChildItem Env: | Where-Object { $_.Name -match '^(?i:NODE_OPTIONS|npm_config_.*|TEMP|TMP)$' } | ForEach-Object { $saved[$_.Name] = $_.Value; Remove-Item -LiteralPath ("Env:" + $_.Name) }
try {
    $env:TEMP = $tmp; $env:TMP = $tmp
    $env:npm_config_userconfig = $userConfig; $env:npm_config_globalconfig = $globalConfig
    $env:npm_config_cache = $cache
    $env:npm_config_logs_dir = (Join-Path $work 'npm-logs')
    $ErrorActionPreference = 'Continue'
    $nodeVersion = & $node --version 2>&1
    $versionExit = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    $nodeVersion | Set-Content -LiteralPath (Join-Path $work 'node-version.log')
    if ($versionExit -ne 0 -or "$nodeVersion" -notmatch '^v(\d+)\.(\d+)\.(\d+)$') { throw 'Could not determine Node version.' }
    if ([int]$Matches[1] -lt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -lt 13)) { throw 'Node 22.13.0 or later is required.' }
    Push-Location $app
    try {
        $ErrorActionPreference = 'Continue'
        & $npm ci --offline --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund --fetch-retries=0 --update-notifier=false *> (Join-Path $work 'npm-ci.log')
        $npmExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($npmExit -ne 0) { throw "npm ci failed with exit code $npmExit; see npm-ci.log." }
        if ((Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash -ne $before) { throw 'Lock file changed during npm ci.' }
        $ErrorActionPreference = 'Continue'
        & $node --permission --allow-fs-read=. --allow-fs-write=./node_modules/@snowluma ./scripts/patch-snowluma-sdk.mjs *> (Join-Path $work 'patch.log')
        $patchExit = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        if ($patchExit -ne 0) { throw "SDK patch failed with exit code $patchExit; see patch.log." }
        if ((Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash -ne $before) { throw 'Lock file changed during SDK patch.' }
    } finally { Pop-Location }
} finally {
    Get-ChildItem Env: | Where-Object { $_.Name -match '^(?i:NODE_OPTIONS|npm_config_.*|TEMP|TMP)$' } | ForEach-Object { Remove-Item -LiteralPath ("Env:" + $_.Name) }
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key], 'Process') }
}
Write-Output 'Client production dependencies prepared offline; host peer dependencies were ignored.'
