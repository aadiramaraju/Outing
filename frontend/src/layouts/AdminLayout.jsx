import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { useAuth } from "../auth/AuthContext.jsx";
import "../admin.css";

const icon = (path) => <svg viewBox="0 0 24 24" aria-hidden="true"><path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;

const navigation = [
  { to: "/admin", label: "Overview", end: true, icon: icon("M4 11.5 12 5l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1v-7.5Z") },
  { to: "/admin/employees", label: "Employees", icon: icon("M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9a6 6 0 0 1 12 0M16 4.5a3.5 3.5 0 0 1 0 6.5m2.5 9a6 6 0 0 0-3-5.2") },
  { to: "/admin/vehicles", label: "Cars", icon: icon("M5 16v-4.5l1.7-4.2A2 2 0 0 1 8.6 6h6.8a2 2 0 0 1 1.9 1.3l1.7 4.2V16M5 16h14M5 16v2m14-2v2M4 11.5h16") },
  { to: "/admin/outings", label: "Outings", icon: icon("M7 3v3m10-3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z") },
  { to: "/admin/finished-trips", label: "Finished trips", icon: icon("M5 12.5 9.5 17 19 7.5") },
  { to: "/admin/assignments", label: "Assignments", icon: icon("M9 5H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3M9 5a3 3 0 0 0 6 0M9 5a3 3 0 0 1 6 0m-6 8 2 2 4-4") },
  { to: "/admin/outing-preview", label: "Outing preview", icon: icon("M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Zm9.5 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z") },
  { to: "/admin/my-ride", label: "My ride", icon: icon("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8.5a7 7 0 0 1 14 0") },
  { to: "/admin/live-map", label: "Live map", icon: icon("M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Zm0-8.6a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8Z") },
];

export default function AdminLayout() {
  const { user, signOut } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const initial = user.name?.slice(0, 1).toUpperCase();

  // Close the mobile drawer after navigating, and lock page scroll while it is open.
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  useEffect(() => {
    document.body.classList.toggle("admin-menu-open", menuOpen);
    if (!menuOpen) return undefined;
    const onKey = (event) => { if (event.key === "Escape") setMenuOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen]);
  useEffect(() => () => document.body.classList.remove("admin-menu-open"), []);

  return <div className="admin-shell">
    <header className="admin-topbar">
      <div className="topbar-left">
        <button className="menu-toggle" onClick={() => setMenuOpen((open) => !open)} aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen} aria-controls="admin-sidebar">
          <span /><span /><span />
        </button>
        <Link className="brand" to="/admin"><span className="brand-mark">O</span><span>outingmate</span></Link>
      </div>
      <div className="topbar-user"><span className="avatar">{initial}</span>
        <span className="user-name">{user.name}</span><button className="text-button" onClick={signOut}>Sign out</button></div>
    </header>
    <div className="admin-body">
      <div className={`sidebar-backdrop${menuOpen ? " is-visible" : ""}`} onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <aside id="admin-sidebar" className={`admin-sidebar${menuOpen ? " is-open" : ""}`}>
        <div className="drawer-head"><span className="brand"><span className="brand-mark">O</span><span>outingmate</span></span>
          <button className="drawer-close" onClick={() => setMenuOpen(false)} aria-label="Close menu">×</button></div>
        <span className="sidebar-label">WORKSPACE</span>
        <nav>
          {navigation.map((item) => <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `admin-nav-link${isActive ? " nav-active" : ""}`}>
            <span className="nav-icon">{item.icon}</span>{item.label}</NavLink>)}
        </nav>
        <div className="sidebar-profile"><span className="sidebar-avatar">{initial}</span>
          <div><strong>{user.name}</strong><small>Administrator</small></div>
          <button className="drawer-signout" onClick={signOut}>Sign out</button></div>
      </aside>
      <main className="admin-main"><Outlet /></main>
    </div>
  </div>;
}
