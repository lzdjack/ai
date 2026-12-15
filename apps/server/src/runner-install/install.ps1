# 云匠执行器安装脚本（Windows；01 §14.5「一行命令接入」；06 §16.14）。在「以管理员身份运行」的 PowerShell 里：
#   & ([scriptblock]::Create((irm <地址>/runner/install.ps1))) -Server <地址> -Token <令牌> -Role bot|release
#     [-CaSha256 <证书指纹>] [-Proxy <代理地址>] [-NoProxy <不走代理的地址>]
# 装成 Windows 服务（开机自启）。服务端用自签证书时，先核对 -CaSha256 给的指纹，对上了才信任；没有跳过检查的选项。
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [Parameter(Mandatory = $true)][string]$Token,
  [ValidateSet('bot', 'release')][string]$Role = 'bot',
  [string]$CaSha256 = '',
  [string]$Proxy = '',
  [string]$NoProxy = ''
)
$ErrorActionPreference = 'Stop'
function Die($m) { Write-Host "云匠执行器安装失败：$m" -ForegroundColor Red; exit 1 }

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Die '请在「以管理员身份运行」的 PowerShell 里执行（要装成 Windows 服务）'
}
$Server = $Server.TrimEnd('/')
$arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { Die '只支持 64 位 Windows' }
$home_ = Join-Path $env:ProgramData 'CloudCraft Runner'
$app = Join-Path $home_ 'app'
$data = Join-Path $home_ "data\$Role"
New-Item -ItemType Directory -Force -Path $home_, $data | Out-Null

if ($Proxy) {
  $env:HTTPS_PROXY = $Proxy; $env:HTTP_PROXY = $Proxy
  if ($NoProxy) { $env:NO_PROXY = $NoProxy }
  [Net.WebRequest]::DefaultWebProxy = New-Object Net.WebProxy($Proxy, $true, ($NoProxy -split ',' | Where-Object { $_ }))
}

$caFile = ''
if ($CaSha256) {
  $want = ($CaSha256 -replace ':', '').ToUpper()
  $u = [Uri]$Server
  $port = if ($u.Port -gt 0) { $u.Port } else { 443 }
  $script:chain = $null
  $tcp = New-Object Net.Sockets.TcpClient($u.Host, $port)
  $ssl = New-Object Net.Security.SslStream($tcp.GetStream(), $false, {
      param($s, $cert, $ch, $err)
      $script:chain = @($ch.ChainElements | ForEach-Object { $_.Certificate })
      $true
    })
  $ssl.AuthenticateAsClient($u.Host)
  $ssl.Dispose(); $tcp.Dispose()
  $sha = [Security.Cryptography.SHA256]::Create()
  $found = $script:chain | Where-Object { (($sha.ComputeHash($_.RawData) | ForEach-Object { $_.ToString('X2') }) -join '') -eq $want } | Select-Object -First 1
  if (-not $found) { Die "服务端证书的指纹对不上（要的是 $CaSha256）。地址可能被别人冒充了，已停下" }
  $caFile = Join-Path $home_ 'server-ca.pem'
  "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($found.RawData, 'InsertLineBreaks') + "`n-----END CERTIFICATE-----`n" | Set-Content -Encoding ascii $caFile
  Import-Certificate -FilePath $caFile -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Write-Host '证书指纹对上了，只信任这张证书'
}

$zip = Join-Path $env:TEMP 'cloudcraft-runner.zip'
$bundle = "$Server/runner/bundle/win32-$arch.zip"
Write-Host "下载执行器 $bundle"
try { Invoke-WebRequest -UseBasicParsing -Uri $bundle -OutFile $zip }
catch {
  if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 404) { Die "这套部署还没放 win32-$arch 的执行器安装包，请联系部署云匠的管理员" }
  Die "下载不了，检查这台机器能不能打开 $Server（$($_.Exception.Message)）"
}
if (Test-Path $app) { Remove-Item -Recurse -Force $app }
Expand-Archive -Path $zip -DestinationPath $app; Remove-Item $zip
$run = Join-Path $app 'run.cmd'
if (-not (Test-Path $run)) { Die '安装包里没有启动程序 run.cmd' }

$envs = @("CC_RUNNER_SERVER=$Server", "CC_RUNNER_ENROLL_TOKEN=$Token", "CC_RUNNER_DIR=$data")
if ($caFile) { $envs += "CC_RUNNER_CA_FILE=$caFile" }
if ($Proxy) { $envs += "HTTPS_PROXY=$Proxy" }
if ($NoProxy) { $envs += "NO_PROXY=$NoProxy" }
$svc = "CloudCraftRunner-$Role"
if (Get-Service $svc -ErrorAction SilentlyContinue) { Stop-Service $svc -ErrorAction SilentlyContinue; sc.exe delete $svc | Out-Null; Start-Sleep 2 }
New-Service -Name $svc -DisplayName "CloudCraft runner ($Role)" -BinaryPathName "`"$app\service.exe`" $Role" -StartupType Automatic | Out-Null
Set-ItemProperty "HKLM:\SYSTEM\CurrentControlSet\Services\$svc" -Name Environment -Type MultiString -Value $envs
Start-Service $svc
Write-Host "已装成 Windows 服务 $svc，开机自启。装好了，回到页面等这台机器上线"
