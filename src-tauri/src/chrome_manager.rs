use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChromeManager;

impl ChromeManager {
    pub fn new() -> Self { ChromeManager }

    fn executable(&self) -> Option<PathBuf> {
        let mut paths = vec![PathBuf::from(r"C:\Program Files\Google\Chrome\Application\chrome.exe"), PathBuf::from(r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe")];
        if let Some(local) = std::env::var_os("LOCALAPPDATA") { paths.push(PathBuf::from(local).join("Google/Chrome/Application/chrome.exe")); }
        paths.into_iter().find(|p| p.is_file())
    }

    pub fn create_profile(&self, profile_name: &str) -> Result<String, String> {
        if !profile_name.starts_with("CloudTools_") || profile_name.contains(['/', '\\']) { return Err("Invalid browser profile name".into()); }
        let local = std::env::var_os("LOCALAPPDATA").ok_or("Local app data is unavailable")?;
        let directory = PathBuf::from(local).join("CloudTools/browser-profiles").join(profile_name);
        std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        Ok(directory.to_string_lossy().into_owned())
    }

    fn profile_command(&self, profile_path: &str) -> Result<Command, String> {
        let exe = self.executable().ok_or("Chrome not found")?;
        let directory = PathBuf::from(profile_path);
        if !directory.is_absolute() { return Err("Browser profile must be an absolute folder".into()); }
        let mut command = Command::new(exe);
        // Existing account paths retain their original Chrome profile layout.
        if directory.parent().and_then(|p| p.file_name()).is_some_and(|n| n == "User Data") {
            command.arg(format!("--user-data-dir={}", directory.parent().unwrap().display()));
            command.arg(format!("--profile-directory={}", directory.file_name().ok_or("Invalid profile path")?.to_string_lossy()));
        } else {
            command.arg(format!("--user-data-dir={}", directory.display()));
        }
        Ok(command)
    }

    pub fn open_profile(&self, profile_path: &str) -> Result<(), String> {
        self.profile_command(profile_path)?.spawn().map_err(|e| format!("Failed to launch Chrome: {e}"))?;
        Ok(())
    }

    pub fn is_chrome_installed(&self) -> bool { self.executable().is_some() }

    pub fn get_chrome_version(&self) -> Option<String> {
        // Read file metadata. chrome.exe --version can open a real user browser
        // and keep stdout open indefinitely on Windows.
        let path = self.executable()?;
        let escaped = path.to_string_lossy().replace('\'', "''");
        let mut command = Command::new("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", &format!("(Get-Item -LiteralPath '{escaped}').VersionInfo.ProductVersion")]);
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().ok()?;
        if !output.status.success() { return None; }
        let version = String::from_utf8(output.stdout).ok()?.trim().to_string();
        (!version.is_empty()).then_some(version)
    }

    pub fn open_google_signin(&self, profile_path: &str) -> Result<(), String> {
        self.profile_command(profile_path)?.arg("https://accounts.google.com/").spawn().map_err(|e| format!("Failed to open Google sign-in: {e}"))?;
        Ok(())
    }
}
