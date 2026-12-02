param(
    [string]$SigningKeyPath,
    [string]$NotesFile,
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$releaseRoot = Join-Path $projectRoot 'src-tauri/target/release'
$repository = 'chumenliuxiang/kedu'
$package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
$config = Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = [string]$package.version
if ($version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
    throw 'Only stable major.minor.patch versions can be staged for the stable update channel.'
}
$cargoPackage = Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri/Cargo.toml') -Raw
if ($config.version -cne $version -or $cargoPackage -notmatch ('(?m)^version\s*=\s*"' + [regex]::Escape($version) + '"\s*$')) {
    throw 'Version numbers in package.json, tauri.conf.json and Cargo.toml must match.'
}
$updater = $config.plugins.updater
if (-not $updater.pubkey -or -not $updater.requireSignedVersion -or
    "https://github.com/$repository/releases/latest/download/latest.json" -cnotin $updater.endpoints) {
    throw 'Updater configuration must use the stable GitHub endpoint, a public key and signed version verification.'
}

$output = Join-Path $releaseRoot "kedu-v$version"
if (Test-Path -LiteralPath $output) {
    throw "Release staging directory already exists: $output"
}
$notes = if ($NotesFile) { Get-Content -LiteralPath $NotesFile -Raw -Encoding utf8 } else { '' }

if (-not $SkipBuild) {
    $previousKey = [Environment]::GetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY')
    if ($SigningKeyPath) {
        $key = Get-Item -LiteralPath $SigningKeyPath
        if ($key.PSIsContainer) { throw 'The signing key path must be a file.' }
        $env:TAURI_SIGNING_PRIVATE_KEY = $key.FullName
    } elseif (-not $previousKey) {
        throw 'Supply -SigningKeyPath or set TAURI_SIGNING_PRIVATE_KEY before building a signed release.'
    }
    Push-Location -LiteralPath $projectRoot
    try {
        & pnpm tauri build --config src-tauri/tauri.release.conf.json
        if ($LASTEXITCODE -ne 0) { throw "Signed Windows build failed with exit code $LASTEXITCODE." }
    } finally {
        Pop-Location
        [Environment]::SetEnvironmentVariable('TAURI_SIGNING_PRIVATE_KEY', $previousKey, 'Process')
    }
}

$installerName = "Kedu_${version}_x64-setup.exe"
$installer = Get-Item -LiteralPath (Join-Path $releaseRoot "bundle/nsis/$($config.productName)_${version}_x64-setup.exe")
$signatureFile = Get-Item -LiteralPath ($installer.FullName + '.sig')
if ($installer.Length -eq 0 -or $installer.VersionInfo.ProductVersion -cne $version) {
    throw 'The Windows installer is empty or its embedded version does not match the release.'
}
$temporary = Join-Path $releaseRoot ('.kedu-v' + $version + '-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $temporary
$stagedInstaller = Join-Path $temporary $installerName
$stagedSignature = $stagedInstaller + '.sig'
$checksum = $stagedInstaller + '.sha256'
$manifest = Join-Path $temporary 'latest.json'
try {
    Copy-Item -LiteralPath $installer.FullName -Destination $stagedInstaller
    Copy-Item -LiteralPath $signatureFile.FullName -Destination $stagedSignature
    $verifier = Join-Path $PSScriptRoot 'update-verifier/Cargo.toml'
    $verifierTarget = Join-Path $projectRoot 'src-tauri/target/update-verifier'
    & cargo run --manifest-path $verifier --target-dir $verifierTarget --quiet --locked -- $stagedInstaller $stagedSignature $version $updater.pubkey
    if ($LASTEXITCODE -ne 0) { throw 'The staged installer did not pass signature and signed version verification.' }

    $signature = (Get-Content -LiteralPath $stagedSignature -Raw).Trim()
    $hash = (Get-FileHash -LiteralPath $stagedInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath $checksum -Encoding ascii -Value "$hash  $installerName"
    $feed = [ordered]@{
        version = $version
        notes = $notes
        platforms = @{
            'windows-x86_64' = @{
                signature = $signature
                url = "https://github.com/$repository/releases/download/v$version/$([uri]::EscapeDataString($installerName))"
            }
        }
    }
    $feed | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifest -Encoding utf8NoBOM
    Move-Item -LiteralPath $temporary -Destination $output
} catch {
    foreach ($file in @($stagedInstaller, $stagedSignature, $checksum, $manifest)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
    }
    if (Test-Path -LiteralPath $temporary -PathType Container) { Remove-Item -LiteralPath $temporary }
    throw
}

Write-Output "Verified release files: $output"
