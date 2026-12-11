use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub display_name: String,
    pub google_email: String,
    pub chrome_profile_path: String,
    pub claude_profile_id: Option<String>,
    pub connection_status: ConnectionStatus,
    pub last_used_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus {
    Connected,
    Disconnected,
    Error,
}

impl ToString for ConnectionStatus {
    fn to_string(&self) -> String {
        match self {
            ConnectionStatus::Connected => "connected".to_string(),
            ConnectionStatus::Disconnected => "disconnected".to_string(),
            ConnectionStatus::Error => "error".to_string(),
        }
    }
}

impl Account {
    pub fn new(display_name: String, google_email: String, chrome_profile_path: String) -> Self {
        let now = chrono::Utc::now().timestamp();
        Account {
            id: Uuid::new_v4().to_string(),
            display_name,
            google_email,
            chrome_profile_path,
            claude_profile_id: None,
            connection_status: ConnectionStatus::Disconnected,
            last_used_at: None,
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub workspace_path: String,
    pub description: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Project {
    pub fn new(name: String, workspace_path: String, description: Option<String>) -> Self {
        let now = chrono::Utc::now().timestamp();
        Project {
            id: Uuid::new_v4().to_string(),
            name,
            workspace_path,
            description,
            created_at: now,
            updated_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PiSession {
    pub id: String,
    pub project_id: Option<String>,
    pub account_id: Option<String>,
    pub status: SessionStatus,
    pub workspace_path: String,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum SessionStatus {
    Idle,
    Running,
    Completed,
    Aborted,
    Error,
}

impl ToString for SessionStatus {
    fn to_string(&self) -> String {
        match self {
            SessionStatus::Idle => "idle".to_string(),
            SessionStatus::Running => "running".to_string(),
            SessionStatus::Completed => "completed".to_string(),
            SessionStatus::Aborted => "aborted".to_string(),
            SessionStatus::Error => "error".to_string(),
        }
    }
}

impl PiSession {
    pub fn new(workspace_path: String, project_id: Option<String>, account_id: Option<String>) -> Self {
        let now = chrono::Utc::now().timestamp();
        PiSession {
            id: Uuid::new_v4().to_string(),
            project_id,
            account_id,
            status: SessionStatus::Idle,
            workspace_path,
            started_at: None,
            ended_at: None,
            created_at: now,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityLog {
    pub id: i64,
    pub account_id: Option<String>,
    pub session_id: Option<String>,
    pub action_type: String,
    pub description: String,
    pub metadata: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardStats {
    pub total_accounts: i32,
    pub active_account: Option<Account>,
    pub chrome_status: String,
    pub claude_status: String,
    pub pi_status: String,
    pub active_sessions: Vec<PiSession>,
    pub recent_activity: Vec<ActivityLog>,
}
