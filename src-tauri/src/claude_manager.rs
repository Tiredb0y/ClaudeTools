use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClaudeManager;

impl ClaudeManager {
    pub fn new() -> Self {
        ClaudeManager
    }

    pub fn is_claude_installed(&self) -> bool {
        crate::desktop_setup::DesktopSetup::detect()
            .map(|info| info["detected"] == true)
            .unwrap_or(false)
    }

    pub fn open_claude(&self) -> Result<(), String> {
        crate::desktop_setup::DesktopSetup::open_desktop()
    }

    pub fn get_claude_config_path(&self) -> Option<String> {
        if let Ok(user_home) = std::env::var("USERPROFILE") {
            let config_path = format!("{}\\AppData\\Roaming\\Claude\\claude_desktop_config.json", user_home);
            if std::path::Path::new(&config_path).exists() {
                return Some(config_path);
            }
        }
        None
    }

    pub fn check_connection_status(&self) -> String {
        if crate::desktop_setup::is_running_for_current_user() {
            "running".to_string()
        } else {
            "disconnected".to_string()
        }
    }
}
