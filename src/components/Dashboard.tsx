import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Account {
  id: string;
  display_name: string;
  google_email: string;
  chrome_profile_path: string;
  claude_profile_id: string | null;
  connection_status: "connected" | "disconnected" | "error";
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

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

interface ActivityLog {
  id: number;
  account_id: string | null;
  session_id: string | null;
  action_type: string;
  description: string;
  metadata: string | null;
  created_at: number;
}

interface DashboardStats {
  total_accounts: number;
  active_account: Account | null;
  chrome_status: string;
  claude_status: string;
  pi_status: string;
  active_sessions: PiSession[];
  recent_activity: ActivityLog[];
}

export default function Dashboard() {
  const [error, setError] = useState("");
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadStats();
  }, []);

  const loadStats = async () => {
    try {
      setLoading(true);
      const data = await invoke<DashboardStats>("get_dashboard_stats");
      setStats(data);
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };

  const openClaude = async () => {
    try {
      await invoke("open_claude_desktop");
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

  if (!stats) {
    return <div className="error-banner" role="alert">{error || "Failed to load dashboard"}<button className="btn btn-secondary" onClick={() => void loadStats()}>Try again</button></div>;
  }

  return (
    <div>
      <div className="page-header">
        <h2>Dashboard</h2>
        <p>Overview of your CloudTools setup</p>
      </div>

      {error && <div className="error-banner" role="alert">{error}</div>}
      {/* Stats Grid */}
      <div className="grid grid-4">
        <div className="stat-card">
          <div className="stat-label">Total Accounts</div>
          <div className="stat-value">{stats.total_accounts}</div>
          <div className="stat-icon">👤</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Chrome Status</div>
          <div className="stat-value">
            <span className={`status-badge ${stats.chrome_status === "installed" ? "connected" : "disconnected"}`}>
              {stats.chrome_status}
            </span>
          </div>
          <div className="stat-icon">🌐</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Claude Desktop</div>
          <div className="stat-value">
            <span className={`status-badge ${stats.claude_status === "running" ? "running" : "disconnected"}`}>
              {stats.claude_status}
            </span>
          </div>
          <div className="stat-icon">💬</div>
          <div style={{ fontSize: "0.72rem", opacity: 0.75 }}>Process status only; sign-in is not verified.</div>
        </div>

        <div className="stat-card">
          <div className="stat-label">Pi Agent</div>
          <div className="stat-value">
            <span className={`status-badge ${stats.pi_status === "installed" ? "connected" : "disconnected"}`}>
              {stats.pi_status}
            </span>
          </div>
          <div className="stat-icon">🤖</div>
        </div>
      </div>

      {/* Active Account */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Active Account</h3>
          {stats.active_account && (
            <button className="btn btn-primary btn-sm" onClick={openClaude}>
              Open Claude
            </button>
          )}
        </div>
        {stats.active_account ? (
          <div className="list-item">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>
                  {stats.active_account.display_name}
                </div>
                <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                  {stats.active_account.google_email}
                </div>
              </div>
              <span className={`status-badge ${stats.active_account.connection_status}`}>
                {stats.active_account.connection_status}
              </span>
            </div>
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-state-icon">👤</div>
            <div className="empty-state-text">No active account</div>
          </div>
        )}
      </div>

      {/* Active Sessions */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Active Pi Sessions</h3>
          <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
            {stats.active_sessions.length} running
          </span>
        </div>
        {stats.active_sessions.length > 0 ? (
          <ul className="list">
            {stats.active_sessions.map((session) => (
              <li key={session.id} className="list-item">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>
                      Session {session.id.substring(0, 8)}
                    </div>
                    <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                      {session.workspace_path}
                    </div>
                  </div>
                  <span className={`status-badge ${session.status}`}>
                    {session.status}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-state">
            <div className="empty-state-icon">🤖</div>
            <div className="empty-state-text">No active sessions</div>
          </div>
        )}
      </div>

      {/* Recent Activity */}
      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Recent Activity</h3>
        </div>
        {stats.recent_activity.length > 0 ? (
          <ul className="list">
            {stats.recent_activity.map((activity) => (
              <li key={activity.id} className="list-item">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <div>
                    <div style={{ fontWeight: 600, marginBottom: "0.25rem" }}>
                      {activity.description}
                    </div>
                    <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                      {activity.action_type}
                    </div>
                  </div>
                  <div style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                    {formatTimestamp(activity.created_at)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="empty-state">
            <div className="empty-state-icon">📝</div>
            <div className="empty-state-text">No recent activity</div>
          </div>
        )}
      </div>
    </div>
  );
}
