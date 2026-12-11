import { version } from "../../package.json";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";

export default function Settings() {
  const [chromeStatus, setChromeStatus] = useState<any>(null);
  const [claudeStatus, setClaudeStatus] = useState<any>(null);
  const [piStatus, setPiStatus] = useState<any>(null);
  const [maintenance, setMaintenance] = useState<any>(null);
  const [maintenanceError, setMaintenanceError] = useState("");
  const [maintenanceStatusError, setMaintenanceStatusError] = useState("");
  const [maintenanceReady, setMaintenanceReady] = useState(false);
  const [maintenanceLog, setMaintenanceLog] = useState<string[]>([]);
  const [maintenanceJob, setMaintenanceJob] = useState("");
  const [maintenanceResult, setMaintenanceResult] = useState<any>(null);
  const [maintenanceOperation, setMaintenanceOperation] = useState("");
  const maintenanceJobRef = useRef("");
  const maintenanceStartingRef = useRef(false);
  const maintenanceStatusEpoch = useRef(0);
  const [updateScope, setUpdateScope] = useState("");
  const [directNetwork, setDirectNetwork] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const install = async () => {
      const listeners: (() => void)[] = [];
      const release = () => listeners.splice(0).forEach((unlisten) => unlisten());
      try {
        listeners.push(await listen<{ jobId: string; message: string }>("pi-maintenance-log", ({ payload }) => {
            if (payload.jobId !== maintenanceJobRef.current) return;
            setMaintenanceLog((lines) => [...lines, payload.message].slice(-1000));
          }));
        listeners.push(await listen<{ jobId: string; record: any }>("pi-maintenance-result", ({ payload }) => {
            if (payload.jobId !== maintenanceJobRef.current) return;
            setMaintenanceResult(payload.record);
            if (!payload.record.success) setMaintenanceError(payload.record.message || "Maintenance operation failed.");
          }));
        listeners.push(await listen<{ jobId: string; code?: number | null; error?: string }>("pi-maintenance-exit", ({ payload }) => {
            if (payload.jobId !== maintenanceJobRef.current) return;
            maintenanceJobRef.current = "";
            setMaintenanceJob("");
            setMaintenanceOperation("");
            if (payload.error) setMaintenanceError(payload.error);
            else if (payload.code !== 0) setMaintenanceError(`Maintenance service exited with code ${payload.code ?? "unknown"}.`);
            void loadMaintenanceStatus();
          }));
        if (disposed) release();
        else { cleanup = release; setMaintenanceReady(true); }
      } catch (error) {
        release();
        if (!disposed) { setMaintenanceReady(false); setMaintenanceError(String(error)); }
      }
    };
    void install();
    return () => { disposed = true; cleanup?.(); };
  }, []);

  const loadMaintenanceStatus = async () => {
    if (maintenanceJobRef.current) return;
    const epoch = ++maintenanceStatusEpoch.current;
    try {
      const status = await invoke("pi_maintenance_status");
      if (epoch !== maintenanceStatusEpoch.current || maintenanceJobRef.current) return;
      setMaintenance(status);
      setMaintenanceStatusError("");
    } catch (error) {
      if (epoch === maintenanceStatusEpoch.current && !maintenanceJobRef.current) setMaintenanceStatusError(String(error));
    }
  };

  const startMaintenance = async (operation: string) => {
    if (maintenanceJobRef.current || maintenanceStartingRef.current) return;
    if (!maintenanceReady) { setMaintenanceError("Maintenance event monitoring is not ready. Reopen Settings before starting an operation."); return; }
    maintenanceStartingRef.current = true;
    let jobId = "";
    try {
      if (operation === "uninstall" && !(await confirmDialog("Remove Pi and its settings/extensions? Conversation files and recoverable data are preserved. API credentials are backed up when possible.", { title: "Remove Pi", kind: "warning", okLabel: "Remove Pi", cancelLabel: "Cancel" }))) return;
      ++maintenanceStatusEpoch.current;
      setMaintenanceError("");
      setMaintenanceStatusError("");
      setMaintenanceLog([]);
      setMaintenanceResult(null);
      jobId = crypto.randomUUID();
      maintenanceJobRef.current = jobId;
      setMaintenanceJob(jobId);
      setMaintenanceOperation(operation);
      const started = await invoke<string>("pi_maintenance_start", { jobId, operation, scope: operation === "update" ? updateScope : "", direct: directNetwork });
      if (started !== jobId) throw new Error("Maintenance service returned an unexpected job ID");
    } catch (error) {
      if (jobId && maintenanceJobRef.current === jobId) { maintenanceJobRef.current = ""; setMaintenanceJob(""); setMaintenanceOperation(""); }
      setMaintenanceError(String(error));
    } finally { maintenanceStartingRef.current = false; }
  };

  const cancelMaintenance = async () => {
    if (!maintenanceJob) return;
    try { await invoke("pi_maintenance_cancel", { jobId: maintenanceJobRef.current }); }
    catch (error) { setMaintenanceError(String(error)); }
  };

  const loadStatus = async () => {
    try {
      setLoading(true);
      const [chrome, claude, pi] = await Promise.all([
        invoke("get_chrome_status"),
        invoke("get_claude_status"),
        invoke("get_pi_status"),
      ]);
      setChromeStatus(chrome);
      setClaudeStatus(claude);
      setPiStatus(pi);
      void loadMaintenanceStatus();
    } catch (error) {
      setMaintenanceError(String(error));
    } finally {
      setLoading(false);
    }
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
      <div className="page-header">
        <h2>Settings</h2>
        <p>System configuration and status</p>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">System Status</h3>
          <button className="btn btn-secondary btn-sm" onClick={loadStatus}>
            Refresh
          </button>
        </div>

        <div className="grid grid-3">
          <div style={{ padding: "1.5rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }}>🌐</div>
            <h4 style={{ marginBottom: "0.5rem" }}>Google Chrome</h4>
            <div style={{ marginBottom: "0.5rem" }}>
              <span className={`status-badge ${chromeStatus?.installed ? "connected" : "disconnected"}`}>
                {chromeStatus?.installed ? "Installed" : "Not Installed"}
              </span>
            </div>
            {chromeStatus?.version && (
              <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                {chromeStatus.version}
              </div>
            )}
          </div>

          <div style={{ padding: "1.5rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }}>💬</div>
            <h4 style={{ marginBottom: "0.5rem" }}>Claude Desktop</h4>
            <div style={{ marginBottom: "0.5rem" }}>
              <span className={`status-badge ${claudeStatus?.installed ? "connected" : "disconnected"}`}>
                {claudeStatus?.installed ? "Installed" : "Not Installed"}
              </span>
            </div>
            <div style={{ marginBottom: "0.5rem" }}>
              <span className={`status-badge ${claudeStatus?.status === "running" ? "running" : "disconnected"}`}>
                {claudeStatus?.status || "Unknown"}
              </span>
            </div>
            <small style={{ color: "var(--text-secondary)" }}>Running means a local process was observed; sign-in and account connectivity are not verified.</small>
          </div>

          <div style={{ padding: "1.5rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }}>🤖</div>
            <h4 style={{ marginBottom: "0.5rem" }}>Pi Agent</h4>
            <div style={{ marginBottom: "0.5rem" }}>
              <span className={`status-badge ${piStatus?.installed ? "connected" : "disconnected"}`}>
                {piStatus?.installed ? "Installed" : "Not Installed"}
              </span>
            </div>
            {piStatus?.version && (
              <div style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
                Version: {piStatus.version}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Managed Pi installation and maintenance</h3>
          <button className="btn btn-secondary btn-sm" onClick={() => void loadMaintenanceStatus()} disabled={!!maintenanceJob}>Refresh installation status</button>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
          <div><strong>{maintenance?.installed ? `Installed · ${maintenance.version || "version unknown"}` : maintenance?.kind === "incomplete" ? "Managed installation incomplete" : "No managed Pi installation detected"}</strong>
            {!maintenance?.installed && <p style={{ color: "var(--text-secondary)", marginTop: ".35rem" }}>Chat can use a separately installed Pi runtime. These controls manage the installation in your configured agent directory.</p>}
            <p style={{ color: "var(--text-secondary)", marginTop: ".35rem" }}>{maintenance?.detail || "Local discovery only; checking status does not download anything."}</p>
            {maintenance?.launcher && <code style={{ wordBreak: "break-all" }}>{maintenance.launcher}</code>}
            {maintenance?.node && <div style={{ color: "var(--text-muted)", fontSize: ".85rem", marginTop: ".25rem" }}>Node: {maintenance.node}</div>}
          </div>
          {maintenanceStatusError && <div className="pi-chats-error" role="alert">Installation status: {maintenanceStatusError}</div>}
          {maintenanceError && <div className="pi-chats-error" role="alert">{maintenanceError}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: ".5rem" }}>
            <button className="btn btn-primary" disabled={!!maintenanceJob || !maintenanceReady} onClick={() => void startMaintenance("install")}>Install Pi</button>
            <button className="btn btn-secondary" disabled={!!maintenanceJob || !maintenanceReady} onClick={() => void startMaintenance("check")}>Check updates</button>
            <select value={updateScope} disabled={!!maintenanceJob} onChange={(event) => setUpdateScope(event.target.value)}>
              <option value="">Pi only</option><option value="--models">Model catalog</option><option value="--extensions">Extensions</option><option value="--all">Pi and all extensions</option>
            </select>
            <button className="btn btn-secondary" disabled={!!maintenanceJob || !maintenanceReady || !maintenance?.installed} onClick={() => void startMaintenance("update")}>Update</button>
            <button className="btn btn-danger" disabled={!!maintenanceJob || !maintenanceReady || !maintenance?.installed} onClick={() => void startMaintenance("uninstall")}>Uninstall safely…</button>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: ".5rem", color: "var(--text-secondary)" }}>
            <input type="checkbox" checked={directNetwork} disabled={!!maintenanceJob} onChange={(event) => setDirectNetwork(event.target.checked)} />
            Use direct network connection (ignore configured proxy)
          </label>
          {maintenanceJob && <div style={{ display: "flex", alignItems: "center", gap: ".75rem" }}><span className="status-badge running">{maintenanceOperation} in progress</span><button className="btn btn-danger btn-sm" onClick={() => void cancelMaintenance()}>Cancel operation</button></div>}
          {maintenanceResult && <p role="status" style={{ color: maintenanceResult.success ? "var(--success)" : "var(--error)" }}>{maintenanceResult.success ? `Finished: ${maintenanceResult.status || "success"}${maintenanceResult.version ? ` · ${maintenanceResult.version}` : ""}` : maintenanceResult.message}</p>}
          <details><summary>Maintenance log ({maintenanceLog.length})</summary><pre style={{ maxHeight: "16rem", overflow: "auto", whiteSpace: "pre-wrap", background: "var(--bg-primary)", padding: ".75rem", borderRadius: ".5rem" }}>{maintenanceLog.join("\n") || "No operation logs yet."}</pre></details>
          <p style={{ color: "var(--text-muted)", fontSize: ".85rem" }}>Pi Chats' maintenance manager is reused without opening its separate Qt window. Uninstall keeps session history and backs up recoverable API credentials; it does not remove other projects' shared dependencies.</p>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">About CloudTools</h3>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div>
            <h4 style={{ marginBottom: "0.5rem" }}>Version</h4>
            <p style={{ color: "var(--text-secondary)" }}>{version}</p>
          </div>

          <div>
            <h4 style={{ marginBottom: "0.5rem" }}>Description</h4>
            <p style={{ color: "var(--text-secondary)" }}>
              CloudTools is a Windows desktop utility for managing multiple Google/Claude accounts 
              and integrating Claude Desktop with Pi Coding Agent.
            </p>
          </div>

          <div>
            <h4 style={{ marginBottom: "0.5rem" }}>Features</h4>
            <ul style={{ paddingLeft: "1.5rem", color: "var(--text-secondary)", lineHeight: 1.8 }}>
              <li>Multi-account management for Google and Claude</li>
              <li>Chrome profile isolation for each account</li>
              <li>Pi Coding Agent session management</li>
              <li>Project workspace organization</li>
              <li>Activity logging and monitoring</li>
            </ul>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Database</h3>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div>
            <h4 style={{ marginBottom: "0.5rem" }}>Location</h4>
            <div style={{ 
              color: "var(--text-muted)", 
              fontSize: "0.875rem", 
              fontFamily: "monospace",
              backgroundColor: "var(--bg-tertiary)",
              padding: "0.75rem",
              borderRadius: "0.5rem",
              wordBreak: "break-all"
            }}>
              %APPDATA%\CloudTools\cloudtools.db
            </div>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "rgba(239, 68, 68, 0.1)", borderRadius: "0.5rem", border: "1px solid var(--error)" }}>
            <h4 style={{ marginBottom: "0.5rem", color: "var(--error)" }}>⚠️ Security Notice</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              CloudTools stores account metadata locally. Provider credentials and browser sign-in data remain in your configured Pi agent directory and Chrome profiles. Protect these directories and your portable Data folder.
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Support & Documentation</h3>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>📖 Documentation</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Check the README.md file in the installation directory for complete documentation.
            </p>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>🔧 Troubleshooting</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              If you encounter issues, check the Logs page for detailed activity information.
            </p>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>🛡️ Privacy</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              CloudTools stores data locally. Prompts and selected attachments are sent to your configured AI provider; browser sign-in uses official external services.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
