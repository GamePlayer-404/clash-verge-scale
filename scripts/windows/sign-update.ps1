param(
    [Parameter(Mandatory = $true)]
    [string]$InstallerPath,

    [Parameter(Mandatory = $true)]
    [string]$Version,

    [Parameter(Mandatory = $true)]
    [string]$DownloadUrl,

    [string]$Notes = "Clash Verge Scale update",

    [string]$KeyPath = $env:TAURI_SIGNING_PRIVATE_KEY_PATH,

    [string]$OutputJsonPath = ""
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $InstallerPath)) {
    throw "Installer not found: $InstallerPath"
}
if ([string]::IsNullOrWhiteSpace($KeyPath) -or -not (Test-Path $KeyPath)) {
    throw "Minisign private key not found. Pass -KeyPath or set TAURI_SIGNING_PRIVATE_KEY_PATH."
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$absInstaller = (Resolve-Path $InstallerPath).Path
$absKey = (Resolve-Path $KeyPath).Path
$sigPath = "$absInstaller.sig"

if ([string]::IsNullOrWhiteSpace($OutputJsonPath)) {
    $OutputJsonPath = Join-Path (Split-Path -Parent $absInstaller) "update.json"
}

$cleanVersion = $Version.TrimStart("v")

Push-Location $repoRoot
try {
    & pnpm exec tauri signer sign -f $absKey --app-version $cleanVersion $absInstaller
    if ($LASTEXITCODE -ne 0) {
        throw "tauri signer sign failed with exit code $LASTEXITCODE"
    }
}
finally {
    Pop-Location
}

if (-not (Test-Path $sigPath)) {
    throw "Signature file not generated: $sigPath"
}

$signature = [System.IO.File]::ReadAllText($sigPath, [System.Text.Encoding]::UTF8).Trim()
$pubDate = [DateTime]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")

$manifest = [ordered]@{
    version   = $cleanVersion
    notes     = $Notes
    pub_date  = $pubDate
    platforms = [ordered]@{
        "windows-x86_64" = [ordered]@{
            signature = $signature
            url       = $DownloadUrl
        }
    }
}

$json = $manifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($OutputJsonPath, $json, [System.Text.UTF8Encoding]::new($false))
Write-Output "SIGNED_OK: sig=$sigPath manifest=$OutputJsonPath"
