//! Disposable real-SQLite regressions; no Tauri, Pi, browser, or user database is launched.
use super::Database;
use crate::{account_manager::AccountManager, activity_logger::ActivityLogger, project_manager::ProjectManager};
use rusqlite::{params, types::Value};
use std::{collections::BTreeMap, fs, path::PathBuf, sync::Arc};

type Snapshot = BTreeMap<&'static str, Vec<Vec<Value>>>;
struct Fixture { db: Arc<Database>, root: PathBuf, account: String, project: String }
impl Fixture {
    fn new() -> Self {
        let db = Arc::new(Database::new(PathBuf::from(":memory:")).unwrap());
        { let c = db.get_connection(); let c = c.lock().unwrap();
          c.pragma_update(None, "foreign_keys", true).unwrap();
          assert_eq!(c.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, i64>(0)).unwrap(), 1); }
        let root = std::env::temp_dir().join(format!("cloudtools-delete-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        for name in ["workspace", "profile", "sessions"] {
            fs::create_dir(root.join(name)).unwrap();
            fs::write(root.join(name).join("sentinel"), format!("fixture {name} سلام")).unwrap();
        }
        let accounts = AccountManager::new(db.clone());
        let account = accounts.create_account("Fixture".into(), "fixture@example.invalid".into(), root.join("profile").to_string_lossy().into_owned()).unwrap();
        let other_account = accounts.create_account("Other".into(), "other@example.invalid".into(), "other-profile".into()).unwrap();
        let projects = ProjectManager::new(db.clone());
        let project = projects.create_project("Fixture".into(), root.join("workspace").to_string_lossy().into_owned(), Some("Keep workspace".into())).unwrap();
        let other_project = projects.create_project("Other".into(), "other-workspace".into(), None).unwrap();
        { let c = db.get_connection(); let c = c.lock().unwrap();
          for (id, a, p) in [("fixture-session", &account.id, &project.id), ("other-session", &other_account.id, &other_project.id)] {
              c.execute("INSERT INTO pi_sessions (id, account_id, project_id, status, workspace_path, started_at, created_at) VALUES (?1, ?2, ?3, 'running', ?4, 42, 41)", params![id, a, p, root.join("workspace").to_string_lossy()]).unwrap();
          }
        }
        let logger = ActivityLogger::new(db.clone());
        for (a, s) in [(&account.id, "fixture-session"), (&other_account.id, "other-session")] {
            logger.log_activity(Some(a.clone()), Some(s.into()), "fixture_created".into(), "Keep audit history سلام".into(), Some("{\"fixture\":true}".into())).unwrap();
        }
        Self { db, root, account: account.id, project: project.id }
    }
    fn snapshot(&self) -> Snapshot {
        let c = self.db.get_connection(); let c = c.lock().unwrap();
        ["accounts", "projects", "pi_sessions", "activity_log"].into_iter().map(|table| {
            let mut stmt = c.prepare(&format!("SELECT * FROM {table} ORDER BY id")).unwrap();
            let rows = stmt.query_map([], |r| (0..r.as_ref().column_count()).map(|i| r.get::<_, Value>(i)).collect::<rusqlite::Result<Vec<_>>>()).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
            (table, rows)
        }).collect()
    }
    fn check_files(&self) {
        for name in ["workspace", "profile", "sessions"] {
            assert_eq!(fs::read(self.root.join(name).join("sentinel")).unwrap(), format!("fixture {name} سلام").as_bytes());
        }
        let c = self.db.get_connection(); let c = c.lock().unwrap();
        let mut check = c.prepare("PRAGMA foreign_key_check").unwrap();
        assert!(!check.query([]).unwrap().next().unwrap().is_some());
    }
    fn block_delete(&self, table: &str) {
        assert!(["accounts", "projects"].contains(&table));
        let c = self.db.get_connection(); let c = c.lock().unwrap();
        c.execute_batch(&format!("CREATE TRIGGER fixture_reject_delete BEFORE DELETE ON {table} BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END;")).unwrap();
    }
}
impl Drop for Fixture { fn drop(&mut self) { fs::remove_dir_all(&self.root).expect("Remove only the owned disposable fixture"); } }

#[test]
fn account_delete_preserves_sessions_history_files_and_other_accounts() {
    let f = Fixture::new(); let mut expected = f.snapshot();
    expected.get_mut("accounts").unwrap().retain(|r| r[0] != Value::Text(f.account.clone()));
    for row in expected.get_mut("pi_sessions").unwrap() { if row[2] == Value::Text(f.account.clone()) { row[2] = Value::Null; } }
    for row in expected.get_mut("activity_log").unwrap() { if row[1] == Value::Text(f.account.clone()) { row[1] = Value::Null; } }
    AccountManager::new(f.db.clone()).delete_account(&f.account).unwrap();
    assert_eq!(f.snapshot(), expected); f.check_files();
}
#[test]
fn project_delete_preserves_sessions_history_files_and_other_projects() {
    let f = Fixture::new(); let mut expected = f.snapshot();
    expected.get_mut("projects").unwrap().retain(|r| r[0] != Value::Text(f.project.clone()));
    for row in expected.get_mut("pi_sessions").unwrap() { if row[1] == Value::Text(f.project.clone()) { row[1] = Value::Null; } }
    ProjectManager::new(f.db.clone()).delete_project(&f.project).unwrap();
    assert_eq!(f.snapshot(), expected); f.check_files();
}
#[test]
fn account_delete_rolls_back_reference_changes_on_failure() {
    let f = Fixture::new(); let before = f.snapshot(); f.block_delete("accounts");
    assert!(AccountManager::new(f.db.clone()).delete_account(&f.account).is_err());
    assert_eq!(f.snapshot(), before); f.check_files();
}
#[test]
fn project_delete_rolls_back_reference_changes_on_failure() {
    let f = Fixture::new(); let before = f.snapshot(); f.block_delete("projects");
    assert!(ProjectManager::new(f.db.clone()).delete_project(&f.project).is_err());
    assert_eq!(f.snapshot(), before); f.check_files();
}
