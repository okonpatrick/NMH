# Creates a reviewable archive from the exact committed HEAD.
# Run from the repository root after committing and pushing the review snapshot.

$ErrorActionPreference = "Stop"

$root = (& git rev-parse --show-toplevel).Trim()
if (-not $root) { throw "Run this script from inside a Git repository." }

Set-Location $root
$dirty = (& git status --porcelain)
if ($dirty) {
  throw "The working tree is dirty. Commit or stash changes before creating the review snapshot."
}

$commit = (& git rev-parse HEAD).Trim()
$outputDirectory = Join-Path $root "docs\verification"
$archive = Join-Path $outputDirectory "nmh-verification-sources.zip"
$manifest = Join-Path $outputDirectory "nmh-verification-sources.sha256.txt"

New-Item -ItemType Directory -Force -Path $outputDirectory | Out-Null
if (Test-Path $archive) { Remove-Item $archive }

& git archive --format=zip --output=$archive HEAD
if ($LASTEXITCODE -ne 0) { throw "git archive failed." }

$hash = (Get-FileHash -Algorithm SHA256 -Path $archive).Hash.ToLowerInvariant()
Set-Content -Path $manifest -Value "commit=$commit`nsha256=$hash"

Write-Output "Created $archive"
Write-Output "Commit: $commit"
Write-Output "SHA-256: $hash"
