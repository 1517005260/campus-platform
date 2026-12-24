# Windows PowerShell. Install via the bundled DSH CLI with Desktop fully closed.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$HarnessDir,
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9.-]+$')][string]$Server,
    [Parameter(Mandatory)][string]$IdentityFile,
    [string]$KnownHostsFile = "$IdentityFile.known_hosts"
)

$ErrorActionPreference = 'Stop'
if (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue) {
    throw 'Exit DeepSeek Harness from the system tray before installing.'
}
$exe = (Resolve-Path -LiteralPath (Join-Path $HarnessDir 'DeepSeek Harness.exe')).Path
$cli = (Resolve-Path -LiteralPath (Join-Path $HarnessDir 'resources\runtime\cli\bin\dsh.cmd')).Path
$node = (Get-Command node.exe).Source
if ([int](& $node -p "process.versions.node.split('.')[0]") -lt 22) { throw 'Node.js 22 or newer is required.' }
$identity = (Resolve-Path -LiteralPath $IdentityFile).Path
$known = (Resolve-Path -LiteralPath $KnownHostsFile).Path
ssh-keygen.exe -F $Server -f $known | Out-Null
if ($LASTEXITCODE) { throw 'Missing verified host key.' }

$homeDir = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME '.dsh' }
$desktop = Join-Path $homeDir 'profiles\desktop'
$manifest = Join-Path $desktop 'package.json'
$before = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$source = Split-Path $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = & $cli --version
if ($LASTEXITCODE -or $version.Trim() -ne $package.engines.dsh) { throw 'Unsupported DSH version.' }

# Keep a local, immutable package installed even after a branch switch.
$dir = Join-Path $HOME '.campus\dsh-campus'
$packages = Join-Path $dir 'packages'
$null = New-Item -ItemType Directory -Path $packages -Force
$stage = Join-Path $packages ([guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $stage
Push-Location -LiteralPath $source
try {
    $packed = npm.cmd pack --silent --offline --ignore-scripts --pack-destination $stage
    if ($LASTEXITCODE) { throw 'Packaging failed.' }
} finally { Pop-Location }
$tempArchive = Join-Path $stage $packed
$hash = (Get-FileHash -LiteralPath $tempArchive -Algorithm SHA256).Hash
$archive = Join-Path $packages "dsh-campus-$hash.tgz"
if (Test-Path -LiteralPath $archive) {
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw 'Invalid package checksum.' }
    Remove-Item -LiteralPath $tempArchive
} else {
    Move-Item -LiteralPath $tempArchive -Destination $archive
}
Remove-Item -LiteralPath $stage

$plugin = Join-Path $desktop 'node_modules\dsh-campus'
$beforeBundles = @($before.dsh.profile.bundles)
if ($beforeBundles -notcontains 'dsh-campus' -or
    $before.dependencies.'dsh-campus' -notlike "*$hash.tgz" -or
    !(Test-Path -LiteralPath (Join-Path $plugin 'index.js'))) {
    $backup = Join-Path $dir ('before-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    $null = New-Item -ItemType Directory -Path $backup
    foreach ($item in 'package.json','pnpm-lock.yaml','pnpm-workspace.yaml') {
        $file = Join-Path $desktop $item
        if (Test-Path -LiteralPath $file) { Copy-Item -LiteralPath $file -Destination $backup }
    }
    & $cli plugin --profile desktop add $archive --offline --ignore-scripts
    if ($LASTEXITCODE) { throw "DSH install failed. Previous manifests are in $backup" }
}
$after = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($name in ($beforeBundles + 'dsh-campus')) {
    if ($after.dsh.profile.bundles -notcontains $name) { throw "Missing bundle: $name" }
}
foreach ($item in $package.files) {
    if ((Get-FileHash (Join-Path $plugin $item)).Hash -ne (Get-FileHash (Join-Path $source $item)).Hash) {
        throw "Installed file mismatch: $item"
    }
}

$config = @{ desktop = $exe; dshHome = $homeDir; server = $Server; identity = $identity; knownHosts = $known; plugin = $plugin }
[IO.File]::WriteAllText((Join-Path $dir 'launch.json'), ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
$launcher = Join-Path $dir 'launch.mjs'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'launch.mjs') -Destination $launcher
& $node $launcher --check
if ($LASTEXITCODE) { throw 'Campus gateway check failed.' }

$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Campus - DeepSeek Harness.lnk'
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
if ((Test-Path -LiteralPath $shortcut) -and $link.Arguments -ne ('"' + $launcher + '"')) {
    throw 'An unrelated desktop shortcut already uses the same name.'
}
$link.TargetPath = $node
$link.Arguments = '"' + $launcher + '"'
$link.WorkingDirectory = $dir
$link.IconLocation = "$exe,0"
$link.Description = 'Campus student demo (SSH tunnel)'
$link.Save()
Write-Output "Installed: $shortcut"
