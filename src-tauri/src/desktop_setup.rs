//! Supported Desktop detection, package staging and official file-open installation.
//! Never writes Desktop configuration, installation files, associations or credentials.
use serde_json::{json, Value};
use std::{path::PathBuf, sync::{Arc, Mutex}, time::{Duration, Instant}};
use sha2::{Digest, Sha256};
const PACKAGE: &[u8] = include_bytes!("../../desktop-pi-extension/pi-chats-message-bridge-0.1.3.mcpb");
pub const VERSION: &str = "0.1.3";
pub fn user_local() -> PathBuf {
    #[cfg(windows)] unsafe {
        #[repr(C)] struct Guid(u32,u16,u16,[u8;8]);
        #[link(name="shell32")] unsafe extern "system" { fn SHGetKnownFolderPath(id:*const Guid,flags:u32,token:*mut std::ffi::c_void,path:*mut *mut u16)->i32; }
        #[link(name="ole32")] unsafe extern "system" { fn CoTaskMemFree(p:*mut std::ffi::c_void); }
        let id=Guid(0xf1b32785,0x6fba,0x4fcf,[0x9d,0x55,0x7b,0x8e,0x7f,0x15,0x70,0x91]);let mut p=std::ptr::null_mut();
        if SHGetKnownFolderPath(&id,0,std::ptr::null_mut(),&mut p)==0 { let mut n=0;while *p.add(n)!=0{n+=1;} let path=PathBuf::from(String::from_utf16_lossy(std::slice::from_raw_parts(p,n)));CoTaskMemFree(p.cast());return path; }
    }
    PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap_or_default())
}
pub fn discovery_dir() -> PathBuf { std::env::var_os("CLOUDTOOLS_BRIDGE_DISCOVERY_DIR").map(PathBuf::from).unwrap_or_else(||user_local().join("CloudTools/desktop-pi-discovery-v2")) }
fn stage() -> Result<PathBuf,String> {
    let hash=format!("{:x}",Sha256::digest(PACKAGE));
    let dir=user_local().join("CloudTools/desktop-pi-extension").join(VERSION).join(hash);
    std::fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
    let file=dir.join(format!("pi-chats-message-bridge-{VERSION}.mcpb"));
    if file.exists() { if std::fs::read(&file).map_err(|e|e.to_string())?!=PACKAGE { return Err("Staged extension integrity mismatch".into()); } }
    else { use std::io::Write;let mut f=std::fs::OpenOptions::new().write(true).create_new(true).open(&file).map_err(|e|e.to_string())?;f.write_all(PACKAGE).and_then(|_|f.sync_all()).map_err(|e|e.to_string())?; }
    Ok(file)
}
fn powershell(script:&str,vars:&[(&str,&std::ffi::OsStr)]) -> Result<Value,String> {
    let system_root=std::env::var_os("SystemRoot").ok_or("Windows system directory is unavailable")?;
    let executable=PathBuf::from(system_root).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    if !executable.is_file(){return Err("Windows PowerShell executable is unavailable".into());}
    let mut cmd=std::process::Command::new(executable);cmd.args(["-NoProfile","-NonInteractive","-Command",script]);
    #[cfg(windows)] {use std::os::windows::process::CommandExt;cmd.creation_flags(0x08000000);}
    for (key,value) in vars {cmd.env(key,value);}
    let output=cmd.output().map_err(|e|e.to_string())?;
    if !output.status.success() {return Err("Desktop detection or official installer launch failed".into());}
    serde_json::from_slice(&output.stdout).map_err(|_|"Invalid Desktop detection response".into())
}
const DETECT: &str = r#"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new();
$p=Get-AppxPackage Claude | Select-Object -First 1;$exe=$null;$kind=$null;$version=$null;$root=$null;$launcher=$null;
if($p){$m=$p|Get-AppxPackageManifest;$app=$m.Package.Applications.Application|Where-Object {$_.Id -eq 'Claude'}|Select-Object -First 1;$exe=Join-Path $p.InstallLocation $app.Executable;$kind='MSIX';$version=$p.Version.ToString();$root=Join-Path $env:CT_REAL_LOCAL ('Claude-Data/claude_'+($p.PackageFamilyName.Split('_')[-1]));$alias=Join-Path $env:CT_REAL_LOCAL 'Microsoft/WindowsApps/claude-desktop.exe';if(Test-Path $alias){$launcher=$alias}}
else{foreach($candidate in @((Join-Path $env:CT_REAL_LOCAL 'AnthropicClaude/Claude.exe'),(Join-Path $env:CT_REAL_LOCAL 'Programs/Claude/Claude.exe'),(Join-Path $env:CT_REAL_LOCAL 'Programs/claude-desktop/Claude.exe'))){if(Test-Path $candidate){$exe=$candidate;$launcher=$candidate;$kind='Conventional';$version=(Get-Item $exe).VersionInfo.ProductVersion;$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'Claude';break}}}
$installed=$null;$manifestPath=$null;
if($root){$extensions=Join-Path $root 'Claude Extensions';if(Test-Path $extensions){foreach($dir in Get-ChildItem -LiteralPath $extensions -Directory | Select-Object -First 128){$mf=Join-Path $dir.FullName 'manifest.json';if((Test-Path $mf) -and (Get-Item $mf).Length -lt 65536){try{$v=Get-Content -LiteralPath $mf -Raw|ConvertFrom-Json;if($v.name -eq 'cloudtools-desktop-pi-bridge'){$installed=$v.version;$manifestPath=$mf;break}}catch{}}}}}
@{detected=[bool]$exe;installationType=$kind;version=$version;executable=$exe;launcher=$launcher;installedVersion=$installed;installedManifest=$manifestPath}|ConvertTo-Json -Compress"#;
pub struct DesktopSetup { state:Mutex<Value>, last:Mutex<Option<Instant>>, working:std::sync::atomic::AtomicBool }
const CURRENT_USER_RUNNING: &str = r#"$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new();$user=$env:USERNAME;$domain=$env:USERDOMAIN;$expected=if($domain){$domain+'\'+$user}else{$user};$p=Get-Process -Name 'Claude' -IncludeUserName -ErrorAction SilentlyContinue|Where-Object {$_.UserName -and ($_.UserName -ieq $expected -or $_.UserName -ieq $user)}|Select-Object -First 1;@{running=[bool]$p}|ConvertTo-Json -Compress"#;
pub fn is_running_for_current_user()->bool {
    powershell(CURRENT_USER_RUNNING,&[]).is_ok_and(|value|value["running"]==true)
}
impl Default for DesktopSetup {fn default()->Self { Self{state:Mutex::new(json!({"state":"Desktop Detected","detail":"Detecting Claude Desktop…"})),last:Mutex::new(None),working:false.into()} }}
fn launch_target(info:&Value)->Result<&str,String> {
    if info["detected"]!=true { return Err("Claude Desktop not found for the current user".into()); }
    info["launcher"].as_str().filter(|value|!value.is_empty())
        .or_else(||info["executable"].as_str().filter(|value|!value.is_empty()))
        .ok_or_else(||"Claude Desktop launcher is unavailable".into())
}
impl DesktopSetup {
    pub fn detect()->Result<Value,String> {
        let local=user_local();
        powershell(DETECT,&[("CT_REAL_LOCAL",local.as_os_str())])
    }
    pub fn open_desktop()->Result<(),String> {
        let info=Self::detect()?;
        let launcher=launch_target(&info)?;
        let result=powershell("$ErrorActionPreference='Stop';Start-Process -FilePath $env:CT_DESKTOP_LAUNCHER;@{opened=$true}|ConvertTo-Json -Compress",&[("CT_DESKTOP_LAUNCHER",std::ffi::OsStr::new(launcher))])?;
        if result["opened"]==true {Ok(())} else {Err("Claude Desktop launch did not complete".into())}
    }
    pub fn snapshot(&self)->Value {self.state.lock().unwrap().clone()}
    pub fn refresh(self:&Arc<Self>, install:bool) {
        use std::sync::atomic::Ordering;
        if !install && self.last.lock().unwrap().is_some_and(|t|t.elapsed()<Duration::from_secs(10)){return;}
        if self.working.swap(true,Ordering::SeqCst){return;}
        let this=self.clone();std::thread::spawn(move || {
            let result=(||->Result<Value,String>{
                let mut info=Self::detect()?;
                if info["detected"]!=true {info["state"]=json!("Claude Desktop Not Installed");info["detail"]=json!("Install the official Claude Desktop application to use this mode.");return Ok(info);}
                if info["installationType"]!="MSIX" {info["state"]=json!("Error");info["detail"]=json!("This security review candidate currently authorizes only the official packaged MSIX Claude Desktop. Conventional-install acceptance is not established.");return Ok(info);}
                let package=stage()?;info["packagePath"]=json!(package);info["requiredVersion"]=json!(VERSION);
                let installed=info["installedVersion"].as_str();
                if installed.is_some_and(|v|v==VERSION) {info["state"]=json!("Extension Installed");return Ok(info);}
                // A security-review build must preserve the working 0.1.1 unless explicitly upgraded.
                if installed==Some("0.1.1") && !install {info["state"]=json!("Installation Required");info["detail"]=json!("Working extension 0.1.1 retained. Review and explicitly approve the separate security candidate before upgrading.");return Ok(info);}
                // Never downgrade a newer/unknown version automatically.
                if installed.is_some_and(|v|v!= "0.1.0" && v!= "0.1.1") {info["state"]=json!("Error");info["detail"]=json!("A different bridge extension version is installed. Review it in Claude Desktop before changing it.");return Ok(info);}
                let marker=package.with_extension("installation-requested");
                info["state"]=json!(if installed.is_some(){"Installation Required"}else{"Extension Missing"});
                if install {
                    let launcher=launch_target(&info)?;
                    *this.state.lock().unwrap()=json!({"state":"Installing Extension","detail":"Approve the Pi Chats Message Bridge in Claude Desktop's official installation dialog."});
                    let result=powershell("$ErrorActionPreference='Stop';Start-Process -FilePath $env:CT_DESKTOP_LAUNCHER -ArgumentList ('\"'+$env:CT_BRIDGE_PACKAGE+'\"');@{opened=$true}|ConvertTo-Json -Compress",&[("CT_DESKTOP_LAUNCHER",std::ffi::OsStr::new(launcher)),("CT_BRIDGE_PACKAGE",package.as_os_str())])?;
                    if result["opened"]!=true{return Err("Official extension installer did not open".into());}
                    std::fs::write(marker,b"Official installer requested; not proof of installation.").map_err(|e|e.to_string())?;
                    info["state"]=json!("Installing Extension");info["detail"]=json!("Complete the genuine Install confirmation in Claude Desktop. No pipe configuration is required.");
                } else {info["state"]=json!("Installation Required");info["detail"]=json!("The extension package is ready. Choose Install extension to open Claude Desktop's official confirmation dialog.");}
                Ok(info)
            })();
            *this.state.lock().unwrap()=result.unwrap_or_else(|e|json!({"state":"Error","detail":e}));*this.last.lock().unwrap()=Some(Instant::now());this.working.store(false,Ordering::SeqCst);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_current_user_launcher_and_falls_back_to_package_executable() {
        let alias=json!({"detected":true,"launcher":r"C:\Users\test\AppData\Local\Microsoft\WindowsApps\claude-desktop.exe","executable":r"C:\Program Files\WindowsApps\Claude.exe"});
        assert!(launch_target(&alias).unwrap().ends_with("claude-desktop.exe"));
        let package=json!({"detected":true,"launcher":null,"executable":r"C:\Program Files\WindowsApps\Claude.exe"});
        assert!(launch_target(&package).unwrap().ends_with("Claude.exe"));
        let conventional=json!({"detected":true,"launcher":"","executable":r"C:\Users\test\AppData\Local\Programs\claude-desktop\Claude.exe"});
        assert!(launch_target(&conventional).unwrap().ends_with("Programs\\claude-desktop\\Claude.exe"));
    }

    #[test]
    fn refuses_launch_when_current_user_has_no_detected_installation() {
        let missing=json!({"detected":false,"launcher":null,"executable":null});
        assert!(launch_target(&missing).is_err());
    }
}
