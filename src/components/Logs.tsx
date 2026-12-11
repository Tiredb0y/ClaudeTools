import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface ActivityLog {
  id: number;
  account_id: string | null;
  session_id: string | null;
  action_type: string;
  description: string;
  metadata: string | null;
  created_at: number;
}

export default function Logs() {
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [limit, setLimit] = useState(50);

  useEffect(() => {
    loadLogs();
  }, [limit]);

  const loadLogs = async () => {
    try {
      setLoading(true);
      const data = await invoke<ActivityLog[]>("get_recent_activity", { limit });
      setLogs(data);
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };

  const formatTimestamp = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleString();
  };

  const getActionTypeColor = (type: string) => {
    if (type.includes("created")) return "var(--success)";
    if (type.includes("deleted")) return "var(--error)";
    if (type.includes("aborted") || type.includes("error")) return "var(--error)";
    if (type.includes("started") || type.includes("running")) return "var(--accent-primary)";
    return "var(--text-secondary)";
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
        <h2>Activity Logs</h2>
        <p>View all CloudTools activity</p>
      </div>

      <div style={{ marginBottom: "1.5rem", display: "flex", gap: "1rem", alignItems: "center" }}>
        <label style={{ color: "var(--text-secondary)" }}>Show:</label>
        <select 
          className="input" 
          value={limit} 
          onChange={(e) => setLimit(Number(e.target.value))}
          style={{ width: "150px" }}
        >
          <option value={25}>Last 25</option>
          <option value={50}>Last 50</option>
          <option value={100}>Last 100</option>
          <option value={200}>Last 200</option>
        </select>
        <button className="btn btn-secondary btn-sm" onClick={loadLogs}>
          Refresh
        </button>
      </div>

      {logs.length > 0 ? (
        <div className="card">
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr style={{ borderBottom: "2px solid var(--border-color)" }}>
                  <th style={{ padding: "1rem", textAlign: "left", color: "var(--text-secondary)", fontSize: "0.875rem", fontWeight: 600 }}>
                    Timestamp
                  </th>
                  <th style={{ padding: "1rem", textAlign: "left", color: "var(--text-secondary)", fontSize: "0.875rem", fontWeight: 600 }}>
                    Action Type
                  </th>
                  <th style={{ padding: "1rem", textAlign: "left", color: "var(--text-secondary)", fontSize: "0.875rem", fontWeight: 600 }}>
                    Description
                  </th>
                  <th style={{ padding: "1rem", textAlign: "left", color: "var(--text-secondary)", fontSize: "0.875rem", fontWeight: 600 }}>
                    Details
                  </th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.id} style={{ borderBottom: "1px solid var(--border-color)" }}>
                    <td style={{ padding: "1rem", fontSize: "0.875rem", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                      {formatTimestamp(log.created_at)}
                    </td>
                    <td style={{ padding: "1rem" }}>
                      <span style={{ 
                        display: "inline-block",
                        padding: "0.25rem 0.75rem",
                        borderRadius: "0.25rem",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                        backgroundColor: "var(--bg-tertiary)",
                        color: getActionTypeColor(log.action_type)
                      }}>
                        {log.action_type}
                      </span>
                    </td>
                    <td style={{ padding: "1rem", fontSize: "0.875rem" }}>
                      {log.description}
                    </td>
                    <td style={{ padding: "1rem", fontSize: "0.875rem", color: "var(--text-muted)" }}>
                      {log.account_id && <div>Account: {log.account_id.substring(0, 8)}</div>}
                      {log.session_id && <div>Session: {log.session_id.substring(0, 8)}</div>}
                      {log.metadata && <div style={{ fontFamily: "monospace", fontSize: "0.75rem" }}>{log.metadata}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-state-icon">📝</div>
          <div className="empty-state-text">No activity logs yet</div>
        </div>
      )}
    </div>
  );
}
