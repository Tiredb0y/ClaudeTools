export default function UsageMonitor() {
  return (
    <div>
      <div className="page-header">
        <h2>Usage Monitor</h2>
        <p>Claude account usage tracking</p>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Claude Usage Information</h3>
        </div>

        <div style={{ padding: "2rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem", marginBottom: "1.5rem" }}>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>📊</div>
            <h3 style={{ marginBottom: "0.75rem" }}>Official Usage Dashboard</h3>
            <p style={{ color: "var(--text-secondary)", marginBottom: "1.5rem" }}>
              CloudTools does not access private Claude usage APIs. 
              Please use the official Claude website to monitor your usage.
            </p>
            <a 
              href="https://claude.ai/settings/usage" 
              target="_blank" 
              rel="noopener noreferrer"
              className="btn btn-primary"
              style={{ textDecoration: "none" }}
            >
              Open Claude Usage Dashboard
            </a>
          </div>
        </div>

        <div style={{ padding: "1.5rem", backgroundColor: "rgba(139, 92, 246, 0.1)", borderRadius: "0.5rem", border: "1px solid var(--accent-primary)" }}>
          <h4 style={{ marginBottom: "0.75rem", color: "var(--accent-primary)" }}>Why can't CloudTools show usage?</h4>
          <ul style={{ paddingLeft: "1.5rem", color: "var(--text-secondary)", lineHeight: 1.6 }}>
            <li>Claude usage data is private and not exposed through public APIs</li>
            <li>Accessing authentication databases would be a security risk</li>
            <li>Reverse-engineering private APIs violates terms of service</li>
            <li>CloudTools prioritizes security and official integration methods</li>
          </ul>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Understanding Claude Usage</h3>
        </div>

        <div className="grid grid-2">
          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>Free Plan</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Limited messages per 5-hour window. Usage resets automatically.
            </p>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>Pro Plan</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Higher limits with priority access during peak times.
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Tips for Managing Usage</h3>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>💡 Use Multiple Accounts</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              CloudTools allows you to manage multiple Google/Claude accounts. 
              Switch between them when you hit usage limits.
            </p>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>⏰ Check Reset Times</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Free plan usage resets every 5 hours. Visit the official usage page to see your next reset time.
            </p>
          </div>

          <div style={{ padding: "1rem", backgroundColor: "var(--bg-tertiary)", borderRadius: "0.5rem" }}>
            <h4 style={{ marginBottom: "0.5rem", fontSize: "1rem" }}>🎯 Be Efficient</h4>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.875rem" }}>
              Combine multiple questions into single prompts. Use Pi's RPC mode for automated tasks.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
