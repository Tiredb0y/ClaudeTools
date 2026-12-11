import { useEffect, useRef, useState } from "react";
import { ChatNavigationContext } from "./components/ChatNavigation";
import "./App.css";
import Dashboard from "./components/Dashboard";
import Accounts from "./components/Accounts";
import Projects from "./components/Projects";
import UsageMonitor from "./components/UsageMonitor";
import Settings from "./components/Settings";
import Logs from "./components/Logs";
import SharedPi from "./components/SharedPi";
import PiChats from "./components/PiChats";
import Agents from "./components/Agents";
import { version } from "../package.json";

type Page = "dashboard" | "accounts" | "agents" | "shared-pi" | "pi-chats" | "projects" | "usage" | "settings" | "logs";
const pages: { id: Page; label: string; path: string; group: string }[] = [
  { id: "pi-chats", label: "Pi Chats", path: "M4 4h16v12H8l-4 4V4Z", group: "Workspace" },
  { id: "shared-pi", label: "Shared Pi", path: "M8 8h8v8H8z M12 2v6m0 8v6M2 12h6m8 0h6", group: "Workspace" },
  { id: "agents", label: "Agents", path: "M5 7h14v13H5z M9 11h.01M15 11h.01M9 16h6M12 3v4", group: "Workspace" },
  { id: "projects", label: "Projects", path: "M3 5h7l2 3h9v12H3V5Z", group: "Workspace" },
  { id: "dashboard", label: "Dashboard", path: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z", group: "Manage" },
  { id: "accounts", label: "Accounts", path: "M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M4 21v-2a8 8 0 0 1 16 0v2", group: "Manage" },
  { id: "usage", label: "Usage Monitor", path: "M4 3v17h17 M8 15l4-5 4 3 5-8", group: "Manage" },
  { id: "logs", label: "Logs", path: "M5 3h14v18H5z M8 8h8M8 12h8M8 16h5", group: "System" },
  { id: "settings", label: "Settings", path: "M4 7h16M4 17h16 M9 4v6M16 14v6", group: "System" },
];
const views = { dashboard: Dashboard, accounts: Accounts, agents: Agents, "shared-pi": SharedPi, "pi-chats": PiChats, projects: Projects, usage: UsageMonitor, settings: Settings, logs: Logs };

function App() {
  const [currentPage, setCurrentPage] = useState<Page>(() => {
    const query = new URLSearchParams(window.location.search);
    return query.get("sharedPi") === "1" ? "shared-pi" : query.get("sharedPi") === "0" ? "dashboard" : "pi-chats";
  });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerContent, setDrawerContent] = useState<HTMLDivElement | null>(null);
  const drawer = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const isChat = currentPage === "pi-chats";
  const closeDrawer = () => setDrawerOpen(false);
  useEffect(() => { setDrawerOpen(false); }, [currentPage]);
  useEffect(() => {
    if (!drawerOpen || !isChat) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    drawer.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setDrawerOpen(false); }
      if (event.key !== "Tab") return;
      const controls = Array.from(drawer.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,a[href],[tabindex="0"]') || []).filter(el => el.getClientRects().length > 0 && el.checkVisibility() && !Array.from(drawer.current?.querySelectorAll('details:not([open])') || []).some(details => details.contains(el) && details.querySelector(':scope > summary') !== el));
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); returnFocus.current?.focus(); };
  }, [drawerOpen, isChat]);
  const View = views[currentPage];
  return <ChatNavigationContext.Provider value={{ open: drawerOpen, toggle: () => setDrawerOpen(value => !value), close: closeDrawer, show: () => setDrawerOpen(true), container: drawerContent }}><div className={`app ${isChat ? "chat-workspace" : ""}`}>
    <a className="skip-link" href="#main">Skip to content</a>
    {isChat && drawerOpen && <div className="chat-drawer-backdrop" onClick={closeDrawer} aria-hidden="true" />}
    <aside ref={drawer} id="chat-navigation" className={`sidebar ${isChat ? "chat-navigation-drawer" : ""}`} hidden={isChat && !drawerOpen} role={isChat ? "dialog" : undefined} aria-modal={isChat ? true : undefined} aria-label={isChat ? "Chat navigation" : undefined}>
      {isChat && <div className="chat-drawer-brand"><span className="brand-mark" aria-hidden="true">C<span>·</span></span><strong>CloudTools</strong><button className="chat-icon-button" aria-label="Close navigation" title="Close navigation (Escape)" onClick={closeDrawer}>×</button></div>}
      {!isChat && <div className="logo"><span className="brand-mark" aria-hidden="true">C<span>·</span></span><div><h1>CloudTools</h1><span className="version">Pi workspace</span></div></div>}
      {isChat && <div className="chat-drawer-content" ref={setDrawerContent} />}
      <details className="chat-app-navigation" open={!isChat || undefined}><summary>Workspace & settings</summary><nav className="nav" aria-label="Main navigation">
        {["Workspace", "Manage", "System"].map(group => <div className="nav-group" key={group}>
          <div className="nav-label">{group}</div>
          {pages.filter(page => page.group === group).map(page => <button key={page.id} className={`nav-item ${currentPage === page.id ? "active" : ""}`} aria-current={currentPage === page.id ? "page" : undefined} onClick={() => setCurrentPage(page.id)}>
            <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={page.path} /></svg><span>{page.label}</span>
          </button>)}
        </div>)}
      </nav></details>
      <div className="sidebar-footer"><span className="local-dot" /> Local workspace <span className="version">v{version}</span></div>
    </aside>
    <div className="workspace-shell" inert={isChat && drawerOpen}>
      {!isChat && <header className="workspace-topbar"><span>Workspace <span className="breadcrumb-divider">/</span> <strong>{pages.find(p => p.id === currentPage)?.label}</strong></span><span className="topbar-note">CloudTools + Pi</span></header>}
      <main id="main" className={`main-content page-${currentPage}`} tabIndex={-1}><View /></main>
    </div>
  </div></ChatNavigationContext.Provider>;
}
export default App;
