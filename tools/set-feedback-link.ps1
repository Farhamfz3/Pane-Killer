# Connects Pane Killer's feedback window to your Discord channel.
#
# In Discord: Server Settings > Integrations > Webhooks > New Webhook, pick
# the channel feedback should go to, then "Copy Webhook URL". Run this (or
# set-feedback-link.cmd) and paste it. It sends a test message, then saves
# the link in config.json next to zpack.json (lightly scrambled, so it isn't
# sitting there as plain text).
$ErrorActionPreference = 'Stop'
$pack = Split-Path -Parent $PSScriptRoot
$cfgFile = Join-Path $pack 'config.json'

Write-Host ''
Write-Host 'Pane Killer: connect feedback to Discord' -ForegroundColor White
Write-Host 'Paste the webhook URL (Discord: Server Settings > Integrations > Webhooks > Copy Webhook URL):'
$url = (Read-Host 'URL').Trim()
if ($url -notmatch '^https://(discord|discordapp|ptb\.discord|canary\.discord)\.com/api/webhooks/\d+/[\w-]+$') {
  Write-Host "That doesn't look like a Discord webhook URL (it should start with https://discord.com/api/webhooks/)." -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

# a test message
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $body = @{ content = 'Pane Killer feedback is connected. Feedback from the feedback window will arrive in this channel.'; username = 'Pane Killer feedback' } | ConvertTo-Json -Compress
  Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
} catch {
  Write-Host ('Discord didn''t take the test message: ' + $_.Exception.Message) -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

# scrambled the same way RetroBar.cs (Feedback.Webhook) unscrambles it
$key = [Text.Encoding]::ASCII.GetBytes('PaneKiller-feedback')
$b = [Text.Encoding]::UTF8.GetBytes($url)
for ($i = 0; $i -lt $b.Length; $i++) { $b[$i] = $b[$i] -bxor $key[$i % $key.Length] }
$value = 'pk1:' + [Convert]::ToBase64String($b)

$cfg = [ordered]@{}
if (Test-Path -LiteralPath $cfgFile) {
  try { (Get-Content -LiteralPath $cfgFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $cfg[$_.Name] = $_.Value } } catch {}
}
$cfg['feedback'] = $value
[IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))

Write-Host ''
Write-Host 'Done. Check your Discord channel for the test message.' -ForegroundColor Green
Write-Host ('Saved to ' + $cfgFile)
Read-Host 'Press Enter to close'
