use crate::database::Database;
use crate::models::ActivityLog;
use anyhow::Result;
use rusqlite::params;
use std::sync::Arc;

pub struct ActivityLogger {
    db: Arc<Database>,
}

impl ActivityLogger {
    pub fn new(db: Arc<Database>) -> Self {
        ActivityLogger { db }
    }

    pub fn log_activity(
        &self,
        account_id: Option<String>,
        session_id: Option<String>,
        action_type: String,
        description: String,
        metadata: Option<String>,
    ) -> Result<()> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();
        let now = chrono::Utc::now().timestamp();

        conn.execute(
            "INSERT INTO activity_log (account_id, session_id, action_type, description, metadata, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![account_id, session_id, action_type, description, metadata, now],
        )?;

        Ok(())
    }

    pub fn get_recent_activity(&self, limit: i32) -> Result<Vec<ActivityLog>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, account_id, session_id, action_type, description, metadata, created_at
             FROM activity_log ORDER BY created_at DESC LIMIT ?1"
        )?;

        let activities = stmt.query_map(params![limit], |row| {
            Ok(ActivityLog {
                id: row.get(0)?,
                account_id: row.get(1)?,
                session_id: row.get(2)?,
                action_type: row.get(3)?,
                description: row.get(4)?,
                metadata: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

        Ok(activities)
    }

    pub fn get_account_activity(&self, account_id: &str, limit: i32) -> Result<Vec<ActivityLog>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, account_id, session_id, action_type, description, metadata, created_at
             FROM activity_log WHERE account_id = ?1 ORDER BY created_at DESC LIMIT ?2"
        )?;

        let activities = stmt.query_map(params![account_id, limit], |row| {
            Ok(ActivityLog {
                id: row.get(0)?,
                account_id: row.get(1)?,
                session_id: row.get(2)?,
                action_type: row.get(3)?,
                description: row.get(4)?,
                metadata: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

        Ok(activities)
    }

    pub fn get_session_activity(&self, session_id: &str, limit: i32) -> Result<Vec<ActivityLog>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, account_id, session_id, action_type, description, metadata, created_at
             FROM activity_log WHERE session_id = ?1 ORDER BY created_at DESC LIMIT ?2"
        )?;

        let activities = stmt.query_map(params![session_id, limit], |row| {
            Ok(ActivityLog {
                id: row.get(0)?,
                account_id: row.get(1)?,
                session_id: row.get(2)?,
                action_type: row.get(3)?,
                description: row.get(4)?,
                metadata: row.get(5)?,
                created_at: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

        Ok(activities)
    }
}
