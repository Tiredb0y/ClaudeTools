import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";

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

export default function Accounts() {
  const [error, setError] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [googleEmail, setGoogleEmail] = useState("");

  useEffect(() => {
    loadAccounts();
  }, []);

  const loadAccounts = async () => {
    try {
      setLoading(true);
      const data = await invoke<Account[]>("list_accounts");
      setAccounts(data);
    } catch (error) {
      setError(String(error));
    } finally {
      setLoading(false);
    }
  };

  const handleCreateAccount = async () => {
    if (!displayName || !googleEmail) return;

    try {
      await invoke("create_account", { displayName, googleEmail });
      setShowModal(false);
      setDisplayName("");
      setGoogleEmail("");
      await loadAccounts();
    } catch (error) {
      console.error("Failed to create account:", error);
      alert("Failed to create account: " + error);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    try {
      if (!(await confirmDialog("Are you sure you want to delete this account?", { title: "Delete account", kind: "warning", okLabel: "Delete", cancelLabel: "Cancel" }))) return;
      await invoke("delete_account", { id });
      await loadAccounts();
    } catch (error) {
      console.error("Failed to delete account:", error);
      alert("Failed to delete account: " + error);
    }
  };

  const handleSwitchAccount = async (id: string) => {
    try {
      await invoke("switch_account", { id });
      await loadAccounts();
    } catch (error) {
      setError(String(error));
    }
  };

  const handleOpenChrome = async (accountId: string) => {
    try {
      await invoke("open_chrome_profile", { accountId });
    } catch (error) {
      console.error("Failed to open Chrome:", error);
      alert("Failed to open Chrome: " + error);
    }
  };

  const handleOpenGoogleSignin = async (accountId: string) => {
    try {
      await invoke("open_google_signin", { accountId });
    } catch (error) {
      console.error("Failed to open Google sign-in:", error);
      alert("Failed to open Google sign-in: " + error);
    }
  };

  const formatTimestamp = (timestamp: number | null) => {
    if (!timestamp) return "Never";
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
        <h2>Account Manager</h2>
        <p>Manage local account records and Chrome profiles. Selecting an account does not switch external authentication.</p>
      </div>

      <div style={{ marginBottom: "1.5rem" }}>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>
          + Add Account
        </button>
      </div>

      {accounts.length > 0 ? (
        <div className="grid grid-2">
          {accounts.map((account) => (
            <div key={account.id} className="card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "1rem" }}>
                <div>
                  <h3 style={{ fontSize: "1.25rem", fontWeight: 600, marginBottom: "0.25rem" }}>
                    {account.display_name}
                  </h3>
                  <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                    {account.google_email}
                  </div>
                </div>
                <span className={`status-badge ${account.connection_status}`}>
                  {account.connection_status}
                </span>
              </div>

              <div style={{ marginBottom: "1rem", paddingTop: "1rem", borderTop: "1px solid var(--border-color)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.5rem" }}>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Last used:</span>
                  <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(account.last_used_at)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>Created:</span>
                  <span style={{ fontSize: "0.875rem" }}>{formatTimestamp(account.created_at)}</span>
                </div>
              </div>

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button 
                  className="btn btn-primary btn-sm"
                  onClick={() => handleSwitchAccount(account.id)}
                >
                  Switch to this account
                </button>
                <button 
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleOpenChrome(account.id)}
                >
                  Open Chrome
                </button>
                <button 
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleOpenGoogleSignin(account.id)}
                >
                  Sign in
                </button>
                <button 
                  className="btn btn-danger btn-sm"
                  onClick={() => handleDeleteAccount(account.id)}
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty-state">
          <div className="empty-state-icon">👤</div>
          <div className="empty-state-text">No accounts yet</div>
          <button className="btn btn-primary" onClick={() => setShowModal(true)}>
            Add your first account
          </button>
        </div>
      )}

      {/* Add Account Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Add New Account</h3>
            </div>

            <div className="form-group">
              <label className="form-label">Display Name</label>
              <input
                type="text"
                className="input"
                placeholder="e.g., Work Account"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Google Email</label>
              <input
                type="email"
                className="input"
                placeholder="email@gmail.com"
                value={googleEmail}
                onChange={(e) => setGoogleEmail(e.target.value)}
              />
            </div>

            <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem", marginBottom: "1rem" }}>
              <div style={{ fontSize: "0.875rem", color: "var(--text-secondary)" }}>
                <strong>Next steps:</strong>
                <ol style={{ marginTop: "0.5rem", paddingLeft: "1.5rem" }}>
                  <li>Create the account record and its app-owned Chrome profile.</li>
                  <li>Choose "Open Chrome" or "Sign in" on the new account card.</li>
                  <li>Complete Google authentication in that browser profile.</li>
                  <li>Claude Desktop sign-in is separate; selecting an account here does not switch its authentication.</li>
                </ol>
              </div>
            </div>

            <div className="modal-footer">
              <button className="btn btn-secondary" onClick={() => setShowModal(false)}>
                Cancel
              </button>
              <button 
                className="btn btn-primary" 
                onClick={handleCreateAccount}
                disabled={!displayName || !googleEmail}
              >
                Create Account
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
