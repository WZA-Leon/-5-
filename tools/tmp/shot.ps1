param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Out,
  [int]$W = 1600,
  [int]$H = 900,
  [int]$Tries = 3
)

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$log = "$Out.log"
$ErrorActionPreference = 'Continue'

for ($i = 1; $i -le $Tries; $i++) {
  if (Test-Path $Out) { Remove-Item $Out -Force }
  $prof = Join-Path $env:TEMP ('kt10-shot-' + [guid]::NewGuid().ToString('N'))
  $edgeArgs = @(
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    "--user-data-dir=$prof",
    "--window-size=$W,$H",
    '--virtual-time-budget=9000',
    '--enable-logging=stderr',
    '--v=0',
    "--screenshot=$Out",
    $Url
  )
  & $edge @edgeArgs 2>&1 | Out-File -Encoding utf8 $log
  if (Test-Path $Out) {
    Write-Output ("OK {0} {1} bytes (try {2})" -f $Out, (Get-Item $Out).Length, $i)
    try { Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue } catch {}
    return
  }
  Write-Output "MISSING try=$i $Out"
  try { Remove-Item -Recurse -Force $prof -ErrorAction SilentlyContinue } catch {}
  Start-Sleep -Milliseconds 700
}
