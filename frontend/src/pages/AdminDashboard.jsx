import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiRequest } from "../api/client.js";

const blankStats = { employees: 0, vehicles: 0, outings: 0, activeOutings: 0, activeDrivers: 0, sharing: 0 };

export default function AdminDashboard() {
  const [stats, setStats] = useState(blankStats);
  const [outings, setOutings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    Promise.all([apiRequest("/employees/"), apiRequest("/vehicles/"), apiRequest("/outings/"), apiRequest("/tracking/latest/"), apiRequest("/assignments/vehicle/")])
      .then(([employees, vehicles, outingsResult, tracking, cars]) => {
        if (!mounted) return;
        setStats({
          employees: employees.filter((item) => item.is_active).length,
          vehicles: vehicles.filter((item) => item.is_active).length,
          outings: outingsResult.length,
          activeOutings: outingsResult.filter((item) => item.status === "active").length,
          // Captains: people set as captain of a car on an outing that hasn't finished.
          activeDrivers: new Set(cars.filter((car) => outingsResult.some((outing) => outing.id === car.outing && !["completed", "cancelled"].includes(outing.status))).map((car) => car.driver)).size,
          sharing: tracking.filter((item) => item.status === "active" && item.location).length,
        });
        setOutings(outingsResult.slice(0, 5));
      }).catch((requestError) => { if (mounted) setError(requestError.message || "Dashboard data could not be loaded."); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const cards = [
    ["Active employees", stats.employees, "♧", "#e9f5f0"], ["Cars", stats.vehicles, "▱", "#edf1fa"],
    ["Total outings", stats.outings, "↗︎", "#fff3e4"], ["Active outings", stats.activeOutings, "◷", "#f1edfa"],
    ["Captains", stats.activeDrivers, "◉", "#e8f2f8"], ["Sharing location", stats.sharing, "⌖", "#e5f5ed"],
  ];

  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">OUTING OPERATIONS</span><h1>Good day, admin</h1><p>Here’s the current picture across your outings.</p></div>
      <Link className="admin-primary-link" to="/admin/outings">+ Create outing</Link></div>
    {error && <div className="notice notice-error admin-error" role="alert">{error}</div>}
    <div className="admin-stat-grid">{cards.map(([label, value, icon, color]) => <article className="admin-stat-card" key={label}>
      <span className="stat-icon" style={{ background: color }}>{icon}</span><span className="stat-label">{label}</span><strong>{loading ? "—" : value}</strong></article>)}</div>
    <section className="admin-panel"><div className="admin-panel-head"><div><span className="eyebrow">SCHEDULE</span><h2>Recent outings</h2></div><Link to="/admin/outings">View all <span>→</span></Link></div>
      {loading ? <div className="admin-table-empty">Loading outing schedule…</div> : outings.length ? <div className="admin-table-wrap"><table className="admin-table">
        <thead><tr><th>OUTING</th><th>DATE</th><th>DESTINATION</th><th>STATUS</th><th /></tr></thead>
        <tbody>{outings.map((outing) => <tr key={outing.id}><td className="table-primary">{outing.name}</td><td>{outing.date}</td><td>{outing.destination || "—"}</td>
          <td><span className={`admin-status admin-status-${outing.status}`}>{outing.status}</span></td><td><Link className="table-action" to="/admin/outings">Open</Link></td></tr>)}</tbody>
      </table></div> : <div className="admin-table-empty"><span>No outings yet.</span><Link to="/admin/outings">Create the first outing</Link></div>}
    </section>
    <section className="quick-links"><Link to="/admin/employees"><span>♧</span><strong>Manage employees</strong><small>Profiles and access</small></Link>
      <Link to="/admin/vehicles"><span>▱</span><strong>Manage cars</strong><small>Company cars</small></Link>
      <Link to="/admin/live-map"><span>⌖</span><strong>Live tracking</strong><small>Watch active vehicles</small></Link></section>
  </div>;
}
