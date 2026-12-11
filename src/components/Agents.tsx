import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, confirm as confirmDialog } from "@tauri-apps/plugin-dialog";

interface PiSession {
  id: string;
  project_id: string | null;
  account_id: string | null;
  status: string;
  workspace_path: string;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
}

interface Project {
  id: string;
  name: string;
  workspace_path: string;
}

export default function Agents() {
  const [error, setError] = useState("");
  const [sessions, setSessions] = useState<PiSession[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [selectedProject, setSelectedProject] = useState("");
  const [customWorkspace, setCustomWorkspace] = useState("");
  const [prompt, setPrompt] = useState("");
  const [selectedSession, setSelectedSession] = useState<string | null>(null);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    try {
      setLoading(true);
      const [sessionsData, projectsData] = await Promise.all([
        invoke<PiSession[]>("list_pi_sessions"),
        invoke<Project[]>("list_projects"),
      ]);
      setSessions(sessionsData);
      setProjects(projectsData);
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
        setCustomWorkspace(selected);
      }
    } catch (error) {
      setError(String(error));
    }
  };

  const handleCreateSession = async () => {
    const workspacePath = selectedProject 
      ? projects.find(p => p.id === selectedProject)?.workspace_path 
      : customWorkspace;

    if (!workspacePath) return;

    try {
      await invoke<PiSession>("create_pi_session", {
        workspacePath,
        projectId: selectedProject || null,
        accountId: null,
      });

      setShowModal(false);
      setSelectedProject("");
      setCustomWorkspace("");
      await loadData();
    } catch (error) {
      console.error("Failed to create session:", error);
      alert("Failed to create session: " + error);
    }
  };

  const handleStartSession = async (sessionId: string) => {
    try {
      await invoke("start_pi_session", { sessionId, model: null });
      await loadData();
    } catch (error) {
      console.error("Failed to start session:", error);
      alert("Failed to start session: " + error);
    }
  };

  const handleSendPrompt = async () => {
    if (!selectedSession || !prompt) return;

    try {
      await invoke("send_pi_prompt", {
        sessionId: selectedSession,
        prompt,
        files: null,
      });
      setPrompt("");
      alert("Prompt accepted by Pi. Open Shared Pi to follow the response.");
    } catch (error) {
      console.error("Failed to send prompt:", error);
      alert("Failed to send prompt: " + error);
    }
  };

  const handleAbortSession = async (sessionId: string) => {
    try {
      if (!(await confirmDialog("Are you sure you want to abort this session?", { title: "Abort session", kind: "warning", okLabel: "Abort", cancelLabel: "Cancel" }))) return;
      await invoke("abort_pi_session", { sessionId });
      await loadData();
    } catch (error) {
      console.error("Failed to abort session:", error);
      alert("Failed to abort session: " + error);
    }
  };

  const formatTimestamp = (timestamp: number | null) => {
    if (!timestamp) return "N/A";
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
        <h2>Pi Agent Manager</h2>
        <p>Control Pi Coding Agent sessions</p>
      </div>

      <div style={{ marginBottom: "1.5rem" }}>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>
          + New Session
        </button>
      </div>

      {sessions.length > 0 ? (
        <div className="grid grid-2">
          {sessions.map((session) => (
            <div key={session.id} className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem" }}>
                <div>
                  <h3 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.25rem" }}>
                    Session {session.id.substring(0, 8)}
                  </h3>
                  <div style={{ 
                    color: "var(--text-muted)", 
                    fontSize: "0.875rem", 
                    fontFamily: "monospace",
                    marginTop: "0.5rem"
                  }}>
                    {session.workspace_path}
                  </div>
                </div>
                <span className={`status-badge ${session.status}`}>
                  {session.status}
                </span>
              </div>

              <div style={{ marginBottom: "1rem", paddingTop: "1rem", borderTop: "1px solid var(--border-color)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Created:</span>
                  <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(session.created_at)}</span>
                </div>
                {session.started_at && (
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Started:</span>
                    <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(session.started_at)}</span>
                  </div>
                )}
                {session.ended_at && (
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Ended:</span>
                    <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(session.ended_at)}</span>
                  </div>
                )}
              </div>

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                {session.status === "idle" && (
                  <button 
                    className="btn btn-success btn-sm"
                    onClick={() => handleStartSession(session.id)}
                  >
                    Start
                  </button>
                )}
                {session.status === "running" && (
                  <>
                    <button 
                      className="btn btn-primary btn-sm"
                      onClick={() => setSelectedSession(session.id)}
                    >
                      Send Prompt
                    </button>
                    <button 
                      className="btn btn-danger btn-sm"
                      onClick={() => handleAbortSession(session.id)}
                    >
                      Abort
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-state-icon">🤖</div>
          <div className="empty-state-text">No Pi sessions yet</div>
          <button className="btn btn-primary" onClick={() => setShowModal(true)}>
            Create your first session
          </button>
        </div>
      )}

      {/* Create Session Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Create New Pi Session</h3>
            </div>

            <div className="form-group">
              <label className="form-label">Select Project</label>
              <select
                className="input"
                value={selectedProject}
                onChange={(e) => {
                  setSelectedProject(e.target.value);
                  setCustomWorkspace("");
                }}
              >
                <option value="">-- Select a project --</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ textAlign: "center", margin: "1rem 0", color: "var(--text-muted)" }}>
              or
            </div>

            <div className="form-group">
              <label className="form-label">Custom Workspace</label>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  type="text"
                  className="input"
                  placeholder="Select workspace folder..."
                  value={customWorkspace}
                  onChange={(e) => {
                    setCustomWorkspace(e.target.value);
                    setSelectedProject("");
                  }}
                  style={{ flex: 1 }}
                />
                <button className="btn btn-secondary" onClick={handleSelectFolder}>
                  Browse
                </button>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                Cancel
              </button>
              <button 
                className="btn btn-primary" 
                onClick={handleCreateSession}
                disabled={!selectedProject && !customWorkspace}
              >
                Create Session
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Send Prompt Modal */}
      {selectedSession && (
        <div className="modal-overlay" onClick={() => setSelectedSession(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Send Prompt to Pi</h3>
            </div>

            <div className="form-group">
              <label className="form-label">Prompt</label>
              <textarea
                className="input"
                placeholder="Enter your prompt for Pi..."
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={6}
                style={{ resize: "vertical" }}
              />
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setSelectedSession(null)}>
                Cancel
              </button>
              <button 
                className="btn btn-primary" 
                onClick={handleSendPrompt}
                disabled={!prompt}
              >
                Send Prompt
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
