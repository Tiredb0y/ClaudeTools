use crate::database::Database;
use crate::models::{Account, ConnectionStatus};
use anyhow::{anyhow, Result};
use rusqlite::{params, OptionalExtension};
use std::sync::Arc;

pub struct AccountManager {
    db: Arc<Database>,
}

impl AccountManager {
    pub fn new(db: Arc<Database>) -> Self {
        AccountManager { db }
    }

    pub fn create_account(&self, display_name: String, google_email: String, chrome_profile_path: String) -> Result<Account> {
        let account = Account::new(display_name, google_email, chrome_profile_path);
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        conn.execute(
            "INSERT INTO accounts (id, display_name, google_email, chrome_profile_path, 
             connection_status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                &account.id,
                &account.display_name,
                &account.google_email,
                &account.chrome_profile_path,
                &account.connection_status.to_string(),
                account.created_at,
                account.updated_at,
            ],
        )?;

        Ok(account)
    }

    pub fn get_account(&self, id: &str) -> Result<Option<Account>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, display_name, google_email, chrome_profile_path, claude_profile_id,
             connection_status, last_used_at, created_at, updated_at FROM accounts WHERE id = ?1"
        )?;

        let account = stmt.query_row(params![id], |row| {
            Ok(Account {
                id: row.get(0)?,
                display_name: row.get(1)?,
                google_email: row.get(2)?,
                chrome_profile_path: row.get(3)?,
                claude_profile_id: row.get(4)?,
                connection_status: match row.get::<_, String>(5)?.as_str() {
                    "connected" => ConnectionStatus::Connected,
                    "error" => ConnectionStatus::Error,
                    _ => ConnectionStatus::Disconnected,
                },
                last_used_at: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        }).optional()?;

        Ok(account)
    }

    pub fn list_accounts(&self) -> Result<Vec<Account>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, display_name, google_email, chrome_profile_path, claude_profile_id,
             connection_status, last_used_at, created_at, updated_at FROM accounts 
             ORDER BY last_used_at DESC, created_at DESC"
        )?;

        let accounts = stmt.query_map([], |row| {
            Ok(Account {
                id: row.get(0)?,
                display_name: row.get(1)?,
                google_email: row.get(2)?,
                chrome_profile_path: row.get(3)?,
                claude_profile_id: row.get(4)?,
                connection_status: match row.get::<_, String>(5)?.as_str() {
                    "connected" => ConnectionStatus::Connected,
                    "error" => ConnectionStatus::Error,
                    _ => ConnectionStatus::Disconnected,
                },
                last_used_at: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

        Ok(accounts)
    }

    pub fn update_account(&self, account: &Account) -> Result<()> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let updated_at = chrono::Utc::now().timestamp();

        conn.execute(
            "UPDATE accounts SET display_name = ?1, google_email = ?2, chrome_profile_path = ?3,
             claude_profile_id = ?4, connection_status = ?5, last_used_at = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                &account.display_name,
                &account.google_email,
                &account.chrome_profile_path,
                &account.claude_profile_id,
                &account.connection_status.to_string(),
                &account.last_used_at,
                updated_at,
                &account.id,
            ],
        )?;

        Ok(())
    }

    pub fn delete_account(&self, id: &str) -> Result<()> {
        let conn = self.db.get_connection();
        let mut conn = conn.lock().unwrap();
        let transaction = conn.transaction()?;

        // Keep session/audit contents and files; detach only the removed account.
        // One transaction also restores these links if the delete fails.
        transaction.execute("UPDATE pi_sessions SET account_id = NULL WHERE account_id = ?1", params![id])?;
        transaction.execute("UPDATE activity_log SET account_id = NULL WHERE account_id = ?1", params![id])?;
        transaction.execute("DELETE FROM accounts WHERE id = ?1", params![id])?;
        transaction.commit()?;

        Ok(())
    }

    pub fn update_last_used(&self, id: &str) -> Result<()> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();
        let now = chrono::Utc::now().timestamp();

        conn.execute(
            "UPDATE accounts SET last_used_at = ?1, updated_at = ?2 WHERE id = ?3",
            params![now, now, id],
        )?;

        Ok(())
    }

    pub fn get_active_account(&self) -> Result<Option<Account>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, display_name, google_email, chrome_profile_path, claude_profile_id,
             connection_status, last_used_at, created_at, updated_at FROM accounts 
             WHERE last_used_at IS NOT NULL ORDER BY last_used_at DESC LIMIT 1"
        )?;

        let account = stmt.query_row([], |row| {
            Ok(Account {
                id: row.get(0)?,
                display_name: row.get(1)?,
                google_email: row.get(2)?,
                chrome_profile_path: row.get(3)?,
                claude_profile_id: row.get(4)?,
                connection_status: match row.get::<_, String>(5)?.as_str() {
                    "connected" => ConnectionStatus::Connected,
                    "error" => ConnectionStatus::Error,
                    _ => ConnectionStatus::Disconnected,
                },
                last_used_at: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        }).optional()?;

        Ok(account)
    }
}
