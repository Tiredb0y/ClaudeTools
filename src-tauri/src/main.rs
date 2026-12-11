// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account_manager;
mod activity_logger;
mod chrome_manager;
mod claude_manager;
mod desktop_pi_bridge;
#[cfg(windows)]
mod desktop_bridge_security;
mod desktop_setup;
mod claude_code;
mod claude_code_owner;
#[cfg(windows)]
mod claude_code_job;
mod database;
mod models;
mod pi_manager;
mod pi_rpc_client;
mod pi_chats;
mod pi_maintenance;
mod chat_attachments;

use account_manager::AccountManager;
use activity_logger::ActivityLogger;
use chrome_manager::ChromeManager;
use claude_manager::ClaudeManager;
use database::Database;
use models::{Account, DashboardStats, PiSession, Project};
use pi_manager::PiManager;
use pi_rpc_client::PiRpcClient;
use project_manager::ProjectManager;
use std::sync::Arc;
use tauri::Manager;
use std::sync::atomic::{AtomicBool, Ordering};

static EXIT_STARTED: AtomicBool = AtomicBool::new(false);

mod project_manager;

#[derive(Clone)]
struct AppState {
    db: Arc<Database>,
    account_manager: Arc<AccountManager>,
    project_manager: Arc<ProjectManager>,
    pi_rpc_client: Arc<PiRpcClient>,
    activity_logger: Arc<ActivityLogger>,
    chrome_manager: Arc<ChromeManager>,
    claude_manager: Arc<ClaudeManager>,
    pi_manager: Arc<PiManager>,
    pi_maintenance: Arc<pi_maintenance::PiMaintenance>,
    claude_code: Arc<claude_code::ClaudeCodeAdapter>,
    desktop_setup: Arc<desktop_setup::DesktopSetup>,
    desktop_bridge: Arc<std::sync::Mutex<Option<Arc<desktop_pi_bridge::DesktopBridge>>>>,
    attachments: Arc<chat_attachments::ManagedAttachments>,
}

#[tauri::command]
async fn desktop_pi_bridge_request(state: tauri::State<'_, AppState>, action: String, mut input: serde_json::Value) -> Result<serde_json::Value, String> {
    // The renderer supplies only IDs. Resolve bytes from the managed store, never from host paths.
    let ids: Vec<String> = serde_json::from_value(input.get("attachmentIds").cloned().unwrap_or(serde_json::json!([]))).map_err(|_|"Invalid attachment IDs")?;
    let mid=input["messageId"].as_str().unwrap_or("").to_owned();
    if action=="enqueue" {
        input.as_object_mut().ok_or("Invalid submission")?.remove("attachments");
        if !ids.is_empty() {
            let cid=input["conversationId"].as_str().ok_or("Missing conversation ID")?;
            let content=input["content"].as_str().ok_or("Missing message content")?;
            input["attachments"]=serde_json::json!(state.attachments.with(|s|s.prepare("desktop",cid,&mid,&ids,content))?);
        }
    }
    let result=(|| -> Result<serde_json::Value,String> {
    let mut bridge = state.desktop_bridge.lock().map_err(|_| "Desktop bridge lock unavailable")?;
    if bridge.is_none() { *bridge = Some(desktop_pi_bridge::DesktopBridge::open(desktop_pi_bridge::DesktopBridge::default_path())?); }
    let bridge = bridge.as_ref().ok_or("Desktop bridge unavailable")?;
    bridge.start()?;
    bridge.publish()?;
    state.desktop_setup.refresh(action=="install",);
    if action=="install" {return Ok(state.desktop_setup.snapshot());}
    let mut result=bridge.request(&action, input, false)?;
    if action=="snapshot" {result["setup"]=state.desktop_setup.snapshot();}
    Ok(result)
    })();
    if action=="enqueue" && !ids.is_empty(){state.attachments.with(|s|s.finish(&mid,result.is_ok()))?;}
    result
}

#[tauri::command]
async fn claude_code_request(app: tauri::AppHandle, state: tauri::State<'_, AppState>, action: String, input: serde_json::Value) -> Result<serde_json::Value, String> {
    state.claude_code.request(&app, action, input).await
}

#[tauri::command]
async fn pi_maintenance_status(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    let maintenance = Arc::clone(&state.pi_maintenance);
    tauri::async_runtime::spawn_blocking(move || maintenance.status(&app).map_err(|e| e.to_string()))
        .await.map_err(|e| format!("Pi installation discovery task failed; outcome remains uncertain: {e}"))?
}

#[tauri::command]
async fn pi_maintenance_start(app: tauri::AppHandle, state: tauri::State<'_, AppState>, job_id: String, operation: String, scope: Option<String>, direct: bool) -> Result<String, String> {
    let maintenance = Arc::clone(&state.pi_maintenance);
    tauri::async_runtime::spawn_blocking(move || maintenance.start(app, job_id, operation, scope.unwrap_or_default(), direct).map_err(|e| e.to_string()))
        .await.map_err(|e| format!("Pi maintenance startup task failed; outcome remains uncertain: {e}"))?
}

#[tauri::command]
fn pi_maintenance_cancel(state: tauri::State<'_, AppState>, job_id: String) -> Result<(), String> {
    state.pi_maintenance.cancel(job_id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn pi_chats_connect(app: tauri::AppHandle, state: tauri::State<'_, AppState>, file: Option<String>, cwd: String, force: bool, runtime: Option<String>) -> Result<serde_json::Value, String> {
    state.pi_rpc_client.connect_chat_runtime(&app, file, cwd, force, runtime).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pi_chats_rpc(app: tauri::AppHandle, state: tauri::State<'_, AppState>, command: String, fields: serde_json::Value) -> Result<serde_json::Value, String> {
    state.pi_rpc_client.chat_rpc(&app, command, fields).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pi_chats_restart(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    state.pi_rpc_client.restart_pi(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pi_chats_state(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    state.pi_rpc_client.chat_state(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pi_chats_events(app: tauri::AppHandle, state: tauri::State<'_, AppState>, since: u64) -> Result<serde_json::Value, String> {
    state.pi_rpc_client.recent_chat_events(&app, since).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn pi_chats_list_conversations(query: Option<String>) -> Result<Vec<pi_chats::ConversationSummary>, String> {
    pi_chats::list_conversations(query)
}

#[tauri::command]
fn pi_chats_get_conversation(file: String) -> Result<pi_chats::Conversation, String> {
    pi_chats::get_conversation(file)
}

#[tauri::command]
fn pi_chats_set_title(file: String, title: String) -> Result<(), String> {
    pi_chats::set_conversation_title(file, title)
}

#[tauri::command]
fn pi_chats_pin(file: String, pinned: bool) -> Result<(), String> {
    pi_chats::toggle_pin(file, pinned)
}

#[tauri::command]
fn pi_chats_save_draft(key: String, draft: String, legacy_key: Option<String>) -> Result<(), String> {
    pi_chats::save_draft(key, draft, legacy_key)
}

#[tauri::command]
fn pi_chats_migrate_preferences() -> Result<serde_json::Value, String> {
    pi_chats::migrate_legacy_preferences()
}

#[tauri::command]
fn pi_chats_get_paths() -> serde_json::Value { pi_chats::configured_paths() }

#[tauri::command]
fn pi_chats_set_paths(agent_dir: String, session_dir: String, node_path: String) -> Result<(), String> {
    pi_chats::save_configured_paths(agent_dir, session_dir, node_path)
}

#[tauri::command]
fn pi_chats_draft_persistence(enabled: bool) -> Result<(), String> {
    pi_chats::set_draft_persistence(enabled)
}

#[tauri::command]
fn pi_chats_load_draft(key: String, legacy_key: Option<String>) -> Option<String> {
    pi_chats::load_draft(key, legacy_key)
}

#[tauri::command]
fn pi_chats_delete_conversation(file: String, title: String) -> Result<(), String> {
    pi_chats::delete_conversation(file, title)
}

#[tauri::command]
fn pi_chats_list_deleted() -> Result<Vec<serde_json::Value>, String> {
    pi_chats::list_deleted()
}

#[tauri::command]
fn pi_chats_restore(folder: String) -> Result<String, String> {
    pi_chats::restore_conversation(folder)
}

#[tauri::command]
fn pi_chats_export(file: String, destination: String, format: String) -> Result<(), String> {
    pi_chats::export_conversation(file, destination, format)
}

// Account Management Commands
#[tauri::command]
async fn create_account(
    state: tauri::State<'_, AppState>,
    display_name: String,
    google_email: String,
) -> Result<Account, String> {
    // Create Chrome profile
    let profile_name = format!("CloudTools_{}", uuid::Uuid::new_v4());
    let chrome_profile_path = state.chrome_manager.create_profile(&profile_name)
        .map_err(|e| format!("Failed to create Chrome profile: {}", e))?;

    // Create account in database
    let account = state.account_manager
        .create_account(display_name.clone(), google_email.clone(), chrome_profile_path)
        .map_err(|e| e.to_string())?;

    // Log activity
    let _ = state.activity_logger.log_activity(
        Some(account.id.clone()),
        None,
        "account_created".to_string(),
        format!("Created account: {}", display_name),
        None,
    );

    Ok(account)
}

#[tauri::command]
async fn list_accounts(state: tauri::State<'_, AppState>) -> Result<Vec<Account>, String> {
    state.account_manager.list_accounts().map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_account(state: tauri::State<'_, AppState>, id: String) -> Result<Option<Account>, String> {
    state.account_manager.get_account(&id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_account(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    state.account_manager.delete_account(&id).map_err(|e| e.to_string())?;
    
    let _ = state.activity_logger.log_activity(
        None,
        None,
        "account_deleted".to_string(),
        "Account deleted".to_string(),
        Some(serde_json::json!({"deletedAccountId": id}).to_string()),
    );
    
    Ok(())
}

#[tauri::command]
async fn switch_account(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    state.account_manager.update_last_used(&id).map_err(|e| e.to_string())?;
    
    let _ = state.activity_logger.log_activity(
        Some(id),
        None,
        "account_switched".to_string(),
        "Switched to account".to_string(),
        None,
    );
    
    Ok(())
}

#[tauri::command]
async fn open_chrome_profile(state: tauri::State<'_, AppState>, account_id: String) -> Result<(), String> {
    let account = state.account_manager.get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Account not found".to_string())?;

    state.chrome_manager.open_profile(&account.chrome_profile_path)?;
    
    let _ = state.activity_logger.log_activity(
        Some(account_id),
        None,
        "chrome_opened".to_string(),
        "Opened Chrome profile".to_string(),
        None,
    );
    
    Ok(())
}

#[tauri::command]
async fn open_google_signin(state: tauri::State<'_, AppState>, account_id: String) -> Result<(), String> {
    let account = state.account_manager.get_account(&account_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Account not found".to_string())?;

    state.chrome_manager.open_google_signin(&account.chrome_profile_path)?;
    
    Ok(())
}

// Project Management Commands
#[tauri::command]
async fn create_project(
    state: tauri::State<'_, AppState>,
    name: String,
    workspace_path: String,
    description: Option<String>,
) -> Result<Project, String> {
    let project = state.project_manager
        .create_project(name.clone(), workspace_path, description)
        .map_err(|e| e.to_string())?;

    let _ = state.activity_logger.log_activity(
        None,
        None,
        "project_created".to_string(),
        format!("Created project: {}", name),
        None,
    );

    Ok(project)
}

#[tauri::command]
async fn list_projects(state: tauri::State<'_, AppState>) -> Result<Vec<Project>, String> {
    state.project_manager.list_projects().map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_project(state: tauri::State<'_, AppState>, id: String) -> Result<Option<Project>, String> {
    state.project_manager.get_project(&id).map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_project(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    state.project_manager.delete_project(&id).map_err(|e| e.to_string())?;
    
    let _ = state.activity_logger.log_activity(
        None,
        None,
        "project_deleted".to_string(),
        "Project deleted".to_string(),
        None,
    );
    
    Ok(())
}

// Pi RPC Commands
#[tauri::command]
async fn create_pi_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    project_id: Option<String>,
    account_id: Option<String>,
) -> Result<PiSession, String> {
    let session = state.pi_rpc_client
                .create_session(&app, workspace_path, project_id.clone(), account_id.clone())
        .await
        .map_err(|e| e.to_string())?;

    let _ = state.activity_logger.log_activity(
        account_id,
        Some(session.id.clone()),
        "pi_session_created".to_string(),
        "Created Pi session".to_string(),
        project_id.map(|id| format!("{{\"project_id\": \"{}\"}}", id)),
    );

    Ok(session)
}

#[tauri::command]
async fn start_pi_session(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    session_id: String,
    model: Option<String>,
) -> Result<(), String> {
    state.pi_rpc_client
                .start_pi_process(&app, &session_id, model)
        .await
        .map_err(|e| e.to_string())?;

    let _ = state.activity_logger.log_activity(
        None,
        Some(session_id),
        "pi_session_started".to_string(),
        "Started Pi session".to_string(),
        None,
    );

    Ok(())
}

#[tauri::command]
async fn send_pi_prompt(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    session_id: String,
    prompt: String,
    files: Option<Vec<String>>,
) -> Result<(), String> {
    state.pi_rpc_client
                .send_prompt(&app, &session_id, prompt.clone(), files)
        .await
        .map_err(|e| e.to_string())?;

    let _ = state.activity_logger.log_activity(
        None,
        Some(session_id),
        "pi_prompt_sent".to_string(),
        format!("Sent Pi prompt ({} characters)", prompt.chars().count()),
        None,
    );

    Ok(())
}

#[tauri::command]
async fn abort_pi_session(app: tauri::AppHandle, state: tauri::State<'_, AppState>, session_id: String) -> Result<(), String> {
    state.pi_rpc_client.abort_session(&app, &session_id).await.map_err(|e| e.to_string())?;

    let _ = state.activity_logger.log_activity(
        None,
        Some(session_id),
        "pi_session_aborted".to_string(),
        "Aborted Pi session".to_string(),
        None,
    );

    Ok(())
}

#[tauri::command]
async fn list_pi_sessions(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<Vec<PiSession>, String> {
    state.pi_rpc_client.list_sessions(&app).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_active_pi_sessions(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<Vec<PiSession>, String> {
    state.pi_rpc_client.get_active_sessions(&app).await.map_err(|e| e.to_string())
}

// System Status Commands
#[tauri::command]
async fn get_chrome_status(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "installed": state.chrome_manager.is_chrome_installed(),
        "version": state.chrome_manager.get_chrome_version(),
    }))
}

#[tauri::command]
async fn get_claude_status(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "installed": state.claude_manager.is_claude_installed(),
        "status": state.claude_manager.check_connection_status(),
    }))
}

#[tauri::command]
async fn get_pi_status(state: tauri::State<'_, AppState>) -> Result<serde_json::Value, String> {
    Ok(serde_json::json!({
        "installed": state.pi_manager.is_pi_installed(),
        "version": state.pi_manager.get_pi_version(),
        "status": state.pi_manager.check_pi_status(),
    }))
}

#[tauri::command]
async fn open_claude_desktop(state: tauri::State<'_, AppState>) -> Result<(), String> {
    state.claude_manager.open_claude()?;
    
    let _ = state.activity_logger.log_activity(
        None,
        None,
        "claude_opened".to_string(),
        "Opened Claude Desktop".to_string(),
        None,
    );
    
    Ok(())
}

// Dashboard Command
#[tauri::command]
async fn get_dashboard_stats(app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<DashboardStats, String> {
    let accounts = state.account_manager.list_accounts().map_err(|e| e.to_string())?;
    let active_account = state.account_manager.get_active_account().map_err(|e| e.to_string())?;
    let active_sessions = state.pi_rpc_client.get_active_sessions(&app).await.map_err(|e| e.to_string())?;
    let recent_activity = state.activity_logger.get_recent_activity(10).map_err(|e| e.to_string())?;

    let chrome_installed = state.chrome_manager.is_chrome_installed();
    let claude_status = state.claude_manager.check_connection_status();
    let pi_status = state.pi_manager.check_pi_status();

    Ok(DashboardStats {
        total_accounts: accounts.len() as i32,
        active_account,
        chrome_status: if chrome_installed { "installed".to_string() } else { "not_installed".to_string() },
        claude_status,
        pi_status,
        active_sessions,
        recent_activity,
    })
}

// Activity Commands
#[tauri::command]
async fn get_recent_activity(state: tauri::State<'_, AppState>, limit: i32) -> Result<Vec<models::ActivityLog>, String> {
    state.activity_logger.get_recent_activity(limit).map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_folder(path: String) -> Result<(), String> {
    let directory = std::path::PathBuf::from(path.trim());
    if !directory.is_absolute() || !directory.is_dir() { return Err("Project folder is not an existing directory".into()); }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&directory)
            .spawn()
            .map_err(|e| format!("Failed to open folder: {}", e))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        return Err("Opening project folders is supported on Windows builds".into());
    }
    Ok(())
}

#[tauri::command]
async fn open_folder_dialog() -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    
    // This will be called from the frontend with proper dialog handling
    Ok(None)
}

fn main() {
    claude_code_owner::run_if_requested();
    // Initialize database
    let app_data_dir = std::env::var("APPDATA")
        .unwrap_or_else(|_| std::env::var("USERPROFILE").unwrap() + "\\AppData\\Roaming");
    let db_dir = format!("{}\\CloudTools", app_data_dir);
    std::fs::create_dir_all(&db_dir).expect("Failed to create database directory");
    
    let db_path = format!("{}\\cloudtools.db", db_dir);
    let db = Arc::new(Database::new(std::path::PathBuf::from(db_path))
        .expect("Failed to initialize database"));

    // Initialize managers
    let account_manager = Arc::new(AccountManager::new(Arc::clone(&db)));
    let project_manager = Arc::new(ProjectManager::new(Arc::clone(&db)));
    let pi_rpc_client = Arc::new(PiRpcClient::new(Arc::clone(&db)));
    let activity_logger = Arc::new(ActivityLogger::new(Arc::clone(&db)));
    let chrome_manager = Arc::new(ChromeManager::new());
    let claude_manager = Arc::new(ClaudeManager::new());
    let pi_manager = Arc::new(PiManager::new());

    let app_state = AppState {
        db,
        account_manager,
        project_manager,
        pi_rpc_client,
        activity_logger,
        chrome_manager,
        claude_manager,
        pi_manager,
        pi_maintenance: Arc::new(pi_maintenance::PiMaintenance::default()),
        claude_code: Arc::new(claude_code::ClaudeCodeAdapter::default()),
        desktop_setup: Arc::new(desktop_setup::DesktopSetup::default()),
        desktop_bridge: Arc::new(std::sync::Mutex::new(None)),
        attachments: Arc::new(chat_attachments::ManagedAttachments::default()),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_os::init())
        .manage(app_state)
        .setup(|app| {
            let state=app.state::<AppState>();
            state.desktop_setup.refresh(false);
            // Start the independent service on app startup, without starting Pi/FCC inference.
            let bridges=state.desktop_bridge.clone();
            tauri::async_runtime::spawn(async move {
                let mut slot=bridges.lock().unwrap();
                match desktop_pi_bridge::DesktopBridge::open(desktop_pi_bridge::DesktopBridge::default_path()).and_then(|b|{b.start()?;b.publish()?;Ok(b)}) {
                    Ok(bridge)=>*slot=Some(bridge),Err(e)=>eprintln!("Desktop bridge startup: {e}")
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            chat_attachments::attachment_request,
            chat_attachments::attachment_send,
            desktop_pi_bridge_request,
            claude_code_request,
            create_account,
            list_accounts,
            get_account,
            delete_account,
            switch_account,
            open_chrome_profile,
            open_google_signin,
            create_project,
            list_projects,
            get_project,
            delete_project,
            create_pi_session,
            start_pi_session,
            send_pi_prompt,
            abort_pi_session,
            list_pi_sessions,
            get_active_pi_sessions,
            pi_chats_connect,
            pi_chats_rpc,
            pi_chats_restart,
            pi_chats_state,
            pi_chats_events,
            pi_maintenance_status,
            pi_maintenance_start,
            pi_maintenance_cancel,
            pi_chats_list_conversations,
            pi_chats_get_conversation,
            pi_chats_set_title,
            pi_chats_pin,
            pi_chats_save_draft,
            pi_chats_migrate_preferences,
            pi_chats_get_paths,
            pi_chats_set_paths,
            pi_chats_draft_persistence,
            pi_chats_load_draft,
            pi_chats_delete_conversation,
            pi_chats_list_deleted,
            pi_chats_restore,
            pi_chats_export,
            get_chrome_status,
            get_claude_status,
            get_pi_status,
            open_claude_desktop,
            get_dashboard_stats,
            get_recent_activity,
            open_folder,
            open_folder_dialog,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if !EXIT_STARTED.swap(true, Ordering::SeqCst) {
                    api.prevent_exit();
                    let app = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(state) = app.try_state::<AppState>() {
                            state.pi_rpc_client.begin_shutdown();
                            state.pi_maintenance.begin_shutdown();
                            if let Ok(bridge) = state.desktop_bridge.lock() { if let Some(bridge) = bridge.as_ref() { bridge.shutdown(); } }
                            state.pi_maintenance.shutdown();
                            state.claude_code.shutdown(&app).await;
                            state.pi_rpc_client.shutdown_bridge().await;
                        }
                        app.exit(code.unwrap_or(0));
                    });
                }
            }
        });
}
