[CmdletBinding()]
param(
 [string]$DataDirectory = (Join-Path $PSScriptRoot 'Data'),
 [string]$PiLauncher = '',
 [string]$NodePath = '',
 [switch]$PassThru,
 [switch]$Wait
)
$ErrorActionPreference='Stop'
$explicitNode=[bool]$NodePath
$exe=Join-Path $PSScriptRoot 'cloudtools.exe'
if(-not (Test-Path -LiteralPath $exe -PathType Leaf)){throw 'cloudtools.exe is missing beside this launcher.'}
$DataDirectory=[IO.Path]::GetFullPath($DataDirectory)
if($DataDirectory -eq [IO.Path]::GetPathRoot($DataDirectory)){throw 'DataDirectory must be a dedicated folder, not a drive root.'}
$DataDirectory=$DataDirectory.TrimEnd('\','/')
$launcherConfig=Join-Path $DataDirectory 'launcher.json'
$settings=$null
if(Test-Path -LiteralPath $launcherConfig){$settings=Get-Content -LiteralPath $launcherConfig -Raw|ConvertFrom-Json}
$oldData=if($settings){[string]$settings.dataDirectory}else{''}
function Rebase-DataPath([string]$Value){
 if(-not $Value -or -not $oldData){return $Value}
 $oldRoot=[IO.Path]::GetFullPath($oldData).TrimEnd('\','/')
 $full=[IO.Path]::GetFullPath($Value)
 if($full.Equals($oldRoot,[StringComparison]::OrdinalIgnoreCase)){return $DataDirectory}
 if($full.StartsWith($oldRoot+'\',[StringComparison]::OrdinalIgnoreCase)){return (Join-Path $DataDirectory $full.Substring($oldRoot.Length+1))}
 return $Value
}
if(-not $PiLauncher -and $settings){$PiLauncher=Rebase-DataPath ([string]$settings.piLauncher)}
if(-not $NodePath -and $settings){$NodePath=Rebase-DataPath ([string]$settings.nodePath)}
if(-not $NodePath){$node=Get-Command node.exe -ErrorAction SilentlyContinue;if($node){$NodePath=$node.Source}}
if($NodePath -and -not (Test-Path -LiteralPath $NodePath -PathType Leaf)){throw 'The configured Node executable was not found. Supply -NodePath.'}
if(-not $PiLauncher){
 foreach($package in @('@earendil-works','@mariozechner')){
  $candidate=Join-Path $env:APPDATA "npm\node_modules\$package\pi-coding-agent\dist\cli.js"
  if(Test-Path -LiteralPath $candidate -PathType Leaf){$PiLauncher=$candidate;break}
 }
}
$paths=@{
 APPDATA=(Join-Path $DataDirectory 'Roaming')
 LOCALAPPDATA=(Join-Path $DataDirectory 'Local')
 TEMP=(Join-Path $DataDirectory 'Temp')
 TMP=(Join-Path $DataDirectory 'Temp')
 PI_CHATS_HOME=(Join-Path $DataDirectory 'PiChats')
 PI_CODING_AGENT_DIR=(Join-Path $DataDirectory 'Agent')
 PI_CODING_AGENT_SESSION_DIR=(Join-Path $DataDirectory 'Sessions')
 WEBVIEW2_USER_DATA_FOLDER=(Join-Path $DataDirectory 'WebView2')
 CLOUDTOOLS_BRIDGE_DISCOVERY_DIR=(Join-Path $DataDirectory 'DesktopDiscovery')
}
$config=Join-Path $paths.PI_CHATS_HOME 'config.json'
$newConfig=-not (Test-Path -LiteralPath $config)
$piConfig=if($newConfig){[pscustomobject]@{agentDir=$paths.PI_CODING_AGENT_DIR;sessionDir=$paths.PI_CODING_AGENT_SESSION_DIR;nodePath=$NodePath}}else{Get-Content -LiteralPath $config -Raw|ConvertFrom-Json}
$changed=$newConfig
foreach($key in @('agentDir','sessionDir','nodePath')){
 if($piConfig.PSObject.Properties[$key] -and $piConfig.$key){
  $rebased=Rebase-DataPath ([string]$piConfig.$key)
  if($rebased -ne $piConfig.$key){$piConfig.$key=$rebased;$changed=$true}
 }
}
if($explicitNode){$piConfig|Add-Member -NotePropertyName nodePath -NotePropertyValue $NodePath -Force;$changed=$true}
$agent=if($piConfig.agentDir){[IO.Path]::GetFullPath([Environment]::ExpandEnvironmentVariables($piConfig.agentDir))}else{$paths.PI_CODING_AGENT_DIR}
$managed=Test-Path -LiteralPath (Join-Path $agent 'install\managed-install.json')
if(-not $managed -and $PiLauncher -and (-not (Test-Path -LiteralPath $PiLauncher -PathType Leaf) -or [IO.Path]::GetExtension($PiLauncher) -ne '.js')){throw 'PiLauncher must be an existing Pi dist\cli.js file. Supply -PiLauncher to correct the saved path.'}
foreach($value in $paths.Values){[IO.Directory]::CreateDirectory($value)|Out-Null}
if($PiLauncher -and -not $managed){
 $bin=Join-Path $agent 'bin';[IO.Directory]::CreateDirectory($bin)|Out-Null
 $url=([uri][IO.Path]::GetFullPath($PiLauncher)).AbsoluteUri|ConvertTo-Json -Compress
 [IO.File]::WriteAllText((Join-Path $bin 'pi-launcher.js'),"import($url).catch(() => { console.error('Pi runtime could not be loaded.'); process.exitCode=1; });`n",[Text.UTF8Encoding]::new($false))
}
if($changed){[IO.File]::WriteAllText($config,($piConfig|ConvertTo-Json),[Text.UTF8Encoding]::new($false))}
[IO.File]::WriteAllText($launcherConfig,(@{piLauncher=$PiLauncher;nodePath=$NodePath;dataDirectory=$DataDirectory}|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
$old=@{}
try{
 foreach($key in $paths.Keys){$old[$key]=[Environment]::GetEnvironmentVariable($key,'Process');[Environment]::SetEnvironmentVariable($key,$paths[$key],'Process')}
 foreach($key in @('PI_SESSION_ID','PI_SESSION_FILE','PI_MODEL','PI_PROVIDER','PI_REASONING_LEVEL','FCC_PI_EXECUTABLE')){
  $old[$key]=[Environment]::GetEnvironmentVariable($key,'Process');[Environment]::SetEnvironmentVariable($key,$null,'Process')
 }
 $process=Start-Process -FilePath $exe -WorkingDirectory $PSScriptRoot -PassThru
 $handle=$process.Handle
 if($PassThru){$process}
 if($Wait){$process.WaitForExit();$process.Refresh();if($process.ExitCode -ne 0){throw "CloudTools exited with code $($process.ExitCode)."}}
}finally{
 foreach($key in $old.Keys){[Environment]::SetEnvironmentVariable($key,$old[$key],'Process')}
}
