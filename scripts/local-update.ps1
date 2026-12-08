# Daily maintenance for 台灣不動產市場觀察 (real-estate.moneyflow.tw):
#   1. pull, 2. fetch data, 3. health check, 4. commit & push (Pages rebuilds), 5. verify live site.
# Run by Windows Task Scheduler (task "tw-real-estate update"), daily 09:30 Taipei.
# 實價登錄 releases land on the 1st/11th/21st; MOI/CBC monthly stats mid/late month.
# Logs: logs\update-YYYY-MM.log, last status: logs\status.json
$ErrorActionPreference = 'Continue'
$repo   = Split-Path -Parent $PSScriptRoot
$python = 'C:\Users\liuch\AppData\Local\Programs\Python\Python313\python.exe'
$git    = 'C:\Program Files\Git\cmd\git.exe'
$logDir = Join-Path $repo 'logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$log = Join-Path $logDir ("update-{0:yyyy-MM}.log" -f (Get-Date))
$status = [ordered]@{ started = (Get-Date).ToString('s'); ok = $false; problems = @() }

function Write-Log($msg) { "{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $msg | Out-File $log -Append -Encoding utf8 }

Set-Location $repo
[Console]::OutputEncoding = [Text.Encoding]::UTF8   # python prints UTF-8
$env:PYTHONIOENCODING = 'utf-8'
Write-Log '--- start'
& $git pull --rebase --quiet origin main 2>&1 | ForEach-Object { Write-Log "git pull: $_" }

$out = & $python scripts\fetch.py 2>&1
$code = $LASTEXITCODE
$out | Select-Object -Last 15 | ForEach-Object { Write-Log "fetch: $_" }
Write-Log "fetch exit $code"
if ($code -ne 0) { $status.problems += "fetch exit $code" }

# ---- health check
try {
  $d = Get-Content (Join-Path $repo 'data\re.json') -Raw -Encoding utf8 | ConvertFrom-Json
  $sale = $d.building.'全國'.sale.PSObject.Properties.Name | Sort-Object | Select-Object -Last 1
  $status.sale_month = $sale
  $status.lvr_season = $d.lvr.last_season
  $status.errors = @($d.errors)
  $age = ((Get-Date) - [datetime]"$sale-01").TotalDays
  if ($age -gt 100) { $status.problems += "建物買賣 data is $([math]::Round($age)) days old" }
  if (@($d.errors).Count -gt 0) { $status.problems += "source errors: $($d.errors -join ' | ')" }
} catch { $status.problems += "re.json unreadable: $_" }

& $git add data
& $git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
  $msg = "data: update {0:yyyy-MM-dd HH:mm}" -f (Get-Date)
  & $git commit --quiet -m $msg 2>&1 | ForEach-Object { Write-Log "git commit: $_" }
  & $git push --quiet origin main 2>&1 | ForEach-Object { Write-Log "git push: $_" }
  Write-Log "push exit $LASTEXITCODE"
  if ($LASTEXITCODE -ne 0) { $status.problems += 'git push failed' }
} else { Write-Log 'no data changes' }

try {
  Start-Sleep -Seconds 60
  $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 'https://real-estate.moneyflow.tw/data/re.json'
  $status.live_http = $r.StatusCode
} catch {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 'https://tommyliu2009.github.io/tw-real-estate/data/re.json'
    $status.live_http = $r.StatusCode; $status.problems += 'custom domain not answering (github.io ok)'
  } catch { $status.problems += "live site check failed: $_" }
}

$status.ok = ($status.problems.Count -eq 0)
$status.finished = (Get-Date).ToString('s')
$status | ConvertTo-Json -Depth 4 | Out-File (Join-Path $logDir 'status.json') -Encoding utf8
Write-Log ("status ok={0} problems={1}" -f $status.ok, ($status.problems -join '; '))
Write-Log '--- end'
exit $code
