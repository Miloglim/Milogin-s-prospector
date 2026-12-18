# 把剪贴板里的 Apify token 写进 %USERPROFILE%\.codex\apify.env
# 用法：在 Apify 控制台点 token 的 Copy，然后运行本脚本。
# 脚本不打印 token 内容，只报长度。

$ErrorActionPreference = 'Stop'

$raw = (Get-Clipboard -Raw)
if (-not $raw) { throw '剪贴板是空的。先在 Apify 控制台点 token 旁边的 Copy。' }
$token = $raw.Trim()

if ($token -notmatch '^apify_api_[A-Za-z0-9]{10,}$') {
  throw "剪贴板内容不像 Apify token（应以 apify_api_ 开头，且只有一行）。当前长度 $($token.Length)。"
}

$dir = Join-Path $env:USERPROFILE '.codex'
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
$file = Join-Path $dir 'apify.env'

Set-Content -LiteralPath $file -Value "APIFY_TOKEN=$token" -Encoding ascii -NoNewline
icacls $file /inheritance:r /grant:r "$($env:USERNAME):F" | Out-Null
Set-Clipboard -Value ' '

Write-Output "token 已写入 $file（长度 $($token.Length)），剪贴板已清空。"
