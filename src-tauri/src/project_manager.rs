use crate::database::Database;
use crate::models::Project;
use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use std::sync::Arc;

pub struct ProjectManager {
    db: Arc<Database>,
}

impl ProjectManager {
    pub fn new(db: Arc<Database>) -> Self {
        ProjectManager { db }
    }

    pub fn create_project(&self, name: String, workspace_path: String, description: Option<String>) -> Result<Project> {
        let project = Project::new(name, workspace_path, description);
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        conn.execute(
            "INSERT INTO projects (id, name, workspace_path, description, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                &project.id,
                &project.name,
                &project.workspace_path,
                &project.description,
                project.created_at,
                project.updated_at,
            ],
        )?;

        Ok(project)
    }

    pub fn get_project(&self, id: &str) -> Result<Option<Project>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, name, workspace_path, description, created_at, updated_at 
             FROM projects WHERE id = ?1"
        )?;

        let project = stmt.query_row(params![id], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                workspace_path: row.get(2)?,
                description: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        }).optional()?;

        Ok(project)
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, name, workspace_path, description, created_at, updated_at 
             FROM projects ORDER BY updated_at DESC"
        )?;

        let projects = stmt.query_map([], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                workspace_path: row.get(2)?,
                description: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

        Ok(projects)
    }

    pub fn update_project(&self, project: &Project) -> Result<()> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();
        let updated_at = chrono::Utc::now().timestamp();

        conn.execute(
            "UPDATE projects SET name = ?1, workspace_path = ?2, description = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                &project.name,
                &project.workspace_path,
                &project.description,
                updated_at,
                &project.id,
            ],
        )?;

        Ok(())
    }

    pub fn delete_project(&self, id: &str) -> Result<()> {
        let conn = self.db.get_connection();
        let mut conn = conn.lock().unwrap();
        let transaction = conn.transaction()?;

        // Removing metadata must not remove sessions, history, or workspace files.
        transaction.execute("UPDATE pi_sessions SET project_id = NULL WHERE project_id = ?1", params![id])?;
        transaction.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
        transaction.commit()?;

        Ok(())
    }

    pub fn get_project_by_path(&self, workspace_path: &str) -> Result<Option<Project>> {
        let conn = self.db.get_connection();
        let conn = conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, name, workspace_path, description, created_at, updated_at 
             FROM projects WHERE workspace_path = ?1"
        )?;

        let project = stmt.query_row(params![workspace_path], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                workspace_path: row.get(2)?,
                description: row.get(3)?,
                created_at: row.get(4)?,
                updated_at: row.get(5)?,
            })
        }).optional()?;

        Ok(project)
    }
}
