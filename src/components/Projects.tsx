import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, confirm as confirmDialog } from "@tauri-apps/plugin-dialog";

interface Project {
  id: string;
  name: string;
  workspace_path: string;
  description: string | null;
  created_at: number;
  updated_at: number;
}

export default function Projects() {
  const [error, setError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [name, setName] = useState("");
  const [workspacePath, setWorkspacePath] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    loadProjects();
  }, []);

  const loadProjects = async () => {
    try {
      setLoading(true);
      const data = await invoke<Project[]>("list_projects");
      setProjects(data);
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };

  const handleSelectFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
      });

      if (selected && typeof selected === "string") {
        setWorkspacePath(selected);
      }
    } catch (error) {
      setError(String(error));
    }
  };

  const handleCreateProject = async () => {
    if (!name || !workspacePath) return;

    try {
      await invoke("create_project", {
        name,
        workspacePath,
        description: description || null,
      });
      setShowModal(false);
      setName("");
      setWorkspacePath("");
      setDescription("");
      await loadProjects();
    } catch (error) {
      console.error("Failed to create project:", error);
      alert("Failed to create project: " + error);
    }
  };

  const handleDeleteProject = async (id: string) => {
    try {
      if (!(await confirmDialog("Are you sure you want to delete this project?", { title: "Delete project", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" }))) return;
      await invoke("delete_project", { id });
      await loadProjects();
    } catch (error) {
      console.error("Failed to delete project:", error);
      alert("Failed to delete project: " + error);
    }
  };

  const handleOpenFolder = async (path: string) => {
    try {
      await invoke("open_folder", { path });
    } catch (error) {
      setError(String(error));
    }
  };

  const formatTimestamp = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleString();
  };

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner"></div>
      </div>
    );
  }

  return (
    <div>
      {error && <div className="error-banner" role="alert">{error}</div>}
      <div className="page-header">
        <h2>Project Manager</h2>
        <p>Manage your development projects</p>
      </div>

      <div style={{ marginBottom: "1.5rem" }}>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>
          + Add Project
        </button>
      </div>

      {projects.length > 0 ? (
        <div className="grid grid-2">
          {projects.map((project) => (
            <div key={project.id} className="card">
              <div style={{ marginBottom: "1rem" }}>
                <h3 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.5rem" }}>
                  {project.name}
                </h3>
                {project.description && (
                  <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem", marginBottom: "0.75rem" }}>
                    {project.description}
                  </p>
                )}
                <div style={{ 
                  color: "var(--text-muted)", 
                  fontSize: "0.875rem", 
                  fontFamily: "monospace",
                  backgroundColor: "var(--bg-tertiary)",
                  padding: "0.5rem",
                  borderRadius: "0.25rem",
                  wordBreak: "break-all"
                }}>
                  {project.workspace_path}
                </div>
              </div>

              <div style={{ marginBottom: "1rem", paddingTop: "1rem", borderTop: "1px solid var(--border-color)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Created:</span>
                  <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(project.created_at)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Updated:</span>
                  <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(project.updated_at)}</span>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button 
                  className="btn btn-primary btn-sm"
                  onClick={() => handleOpenFolder(project.workspace_path)}
                >
                  Open Folder
                </button>
                <button 
                  className="btn btn-danger btn-sm"
                  onClick={() => handleDeleteProject(project.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-state-icon">📁</div>
          <div className="empty-state-text">No projects yet</div>
          <button className="btn btn-primary" onClick={() => setShowModal(true)}>
            Add your first project
          </button>
        </div>
      )}

      {/* Add Project Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Add New Project</h3>
            </div>

            <div className="form-group">
              <label className="form-label">Project Name</label>
              <input
                type="text"
                className="input"
                placeholder="e.g., My Web App"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Workspace Path</label>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  type="text"
                  className="input"
                  placeholder="Select project folder..."
                  value={workspacePath}
                  onChange={(e) => setWorkspacePath(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button className="btn btn-secondary" onClick={handleSelectFolder}>
                  Browse
                </button>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Description (Optional)</label>
              <textarea
                className="input"
                placeholder="Brief description of the project..."
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                style={{ resize: "vertical" }}
              />
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                Cancel
              </button>
              <button 
                className="btn btn-primary" 
                onClick={handleCreateProject}
                disabled={!name || !workspacePath}
              >
                Add Project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
