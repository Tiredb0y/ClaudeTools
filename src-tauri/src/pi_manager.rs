use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiManager;

impl PiManager {
    pub fn new() -> Self { PiManager }

    fn launcher(&self) -> Option<(PathBuf, Vec<String>)> {
        if let Some(exe) = std::env::var_os("FCC_PI_EXECUTABLE").filter(|value| !value.is_empty()) {
            return Some((exe.into(), vec![]));
        }
        let agent = crate::pi_chats::configured_agent_dir();
        let mut launchers = vec![agent.join("bin/pi-launcher.js")];
        for key in ["APPDATA", "LOCALAPPDATA"] {
            if let Some(base) = std::env::var_os(key) {
                for package in ["@earendil-works", "@mariozechner"] {
                    launchers.push(PathBuf::from(&base).join("npm/node_modules").join(package).join("pi-coding-agent/dist/cli.js"));
                }
            }
        }
        if let Some(script) = launchers.into_iter().find(|p| p.is_file()) {
            let node = crate::pi_chats::configured_node_path().unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" }));
            return Some((node, vec![script.to_string_lossy().into_owned()]));
        }
        let fcc = PathBuf::from(std::env::var_os("USERPROFILE")?).join(".local/bin/fcc-pi.exe");
        fcc.is_file().then_some((fcc, vec![]))
    }

    pub fn is_pi_installed(&self) -> bool { self.launcher().is_some() }

    pub fn get_pi_version(&self) -> Option<String> {
        let (exe, args) = self.launcher()?;
        let mut command = Command::new(exe);
        command.args(args).arg("--version");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let output = command.output().ok()?;
        if !output.status.success() { return None; }
        let version = String::from_utf8(output.stdout).ok()?.trim().to_string();
        (!version.is_empty()).then_some(version)
    }

    pub fn check_pi_status(&self) -> String {
        if self.is_pi_installed() { "installed".into() } else { "not_installed".into() }
    }

    pub fn get_pi_config_dir(&self) -> Option<String> {
        let dir = crate::pi_chats::configured_agent_dir();
        dir.is_dir().then(|| dir.to_string_lossy().into_owned())
    }

    pub fn get_pi_session_dir(&self) -> Option<String> {
        let dir = crate::pi_chats::configured_session_root();
        dir.is_dir().then(|| dir.to_string_lossy().into_owned())
    }
}
