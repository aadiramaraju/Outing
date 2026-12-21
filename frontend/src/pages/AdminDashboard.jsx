import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiRequest } from "../api/client.js";

const blankStats = { employees: 0, vehicles: 0, upcoming: 0, finished: 0, captains: 0, sharing: 0 };

const ICONS = {
  people: <path d="M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 1a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM2.5 19c.4-3 2.7-5 5.5-5s5.1 2 5.5 5M14 14.3c.6-.2 1.3-.3 2-.3 2.4 0 4.3 1.7 4.6 4.6" />,
  car: <><path d="M5 16v-4.5l1.7-4.2A2 2 0 0 1 8.6 6h6.8a2 2 0 0 1 1.9 1.3l1.7 4.2V16M5 16h14M5 16v2m14-2v2M4 11.5h16" /><circle cx="8" cy="13.7" r=".6" /><circle cx="16" cy="13.7" r=".6" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="14" rx="2.5" /><path d="M4 10h16M8.5 3.5v4m7-4v4" /></>,
  flag: <path d="M6 20V4.5m0 .5c4-2 6 2 12 0v8c-6 2-8-2-12 0" />,
  wheel: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2" /><path d="M12 14v6M10.2 11.2 4.5 9.5m9.3 1.7 5.7-1.7" /></>,
  pin: <><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" /><circle cx="12" cy="10" r="2.4" /></>,
  seat: <path d="M7 4v9a2 2 0 0 0 2 2h7m-9 0-1 5m10-5 1 5M7 9h8" />,
  preview: <><rect x="3.5" y="5" width="17" height="14" rx="2.5" /><path d="M3.5 9.5h17M8 14h4" /></>,
};
const Icon = ({ name, size = 20 }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>;

function greeting() {
  const hour = new Date().getHours();
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}
function parseDay(value) { return value ? new Date(`${value}T00:00:00`) : null; }
function daysFromToday(value) {
  const day = parseDay(value);
  if (!day) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return Math.round((day - today) / 86400000);
}
function whenLabel(value) {
  const days = daysFromToday(value);
  if (days === null) return "";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1) return `In ${days} days`;
  return days === -1 ? "Yesterday" : `${-days} days ago`;
}
const count = (value) => (Array.isArray(value) ? value.length : 0);
const isOpen = (outing) => !["completed", "cancelled"].includes(outing.status);

export default function AdminDashboard() {
  const [stats, setStats] = useState(blankStats);
  const [outings, setOutings] = useState([]);
  const [carsByOuting, setCarsByOuting] = useState(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    Promise.all([apiRequest("/employees/"), apiRequest("/vehicles/"), apiRequest("/outings/"), apiRequest("/tracking/latest/"), apiRequest("/assignments/vehicle/")])
      .then(([employees, vehicles, outingsResult, tracking, cars]) => {
        if (!mounted) return;
        const open = outingsResult.filter(isOpen);
        const openIds = new Set(open.map((outing) => outing.id));
        setStats({
          employees: employees.filter((item) => item.is_active).length,
          vehicles: vehicles.filter((item) => item.is_active).length,
          upcoming: open.length,
          finished: outingsResult.filter((item) => item.status === "completed").length,
          // Captains: people set as captain of a car on an outing that hasn't finished.
          captains: new Set(cars.filter((car) => openIds.has(car.outing)).map((car) => car.driver)).size,
          sharing: tracking.filter((item) => item.status === "active" && item.location).length,
        });
        const byOuting = new Map();
        cars.forEach((car) => byOuting.set(car.outing, (byOuting.get(car.outing) || 0) + 1));
        setCarsByOuting(byOuting);
        setOutings(outingsResult);
      }).catch((requestError) => { if (mounted) setError(requestError.message || "Dashboard data could not be loaded."); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const upcoming = outings.filter(isOpen).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const next = upcoming[0];
  const finished = outings.filter((item) => item.status === "completed").sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 3);
  const today = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });

  const tiles = [
    ["Employees", stats.employees, "people", "green", "/admin/employees"],
    ["Cars", stats.vehicles, "car", "blue", "/admin/vehicles"],
    ["Upcoming outings", stats.upcoming, "calendar", "orange", "/admin/outings"],
    ["Finished trips", stats.finished, "flag", "purple", "/admin/outings"],
    ["Captains", stats.captains, "wheel", "teal", "/admin/assignments"],
    ["Sharing location", stats.sharing, "pin", "live", "/admin/live-map"],
  ];

  return <div className="admin-page ov-page">
    <section className="ov-hero">
      <div className="ov-hero-text">
        <span className="ov-today">{today}</span>
        <h1>{greeting()}, admin</h1>
        <p>{loading ? "Loading the latest picture…" : upcoming.length
          ? `${upcoming.length} outing${upcoming.length === 1 ? "" : "s"} coming up${stats.sharing ? ` · ${stats.sharing} car${stats.sharing === 1 ? "" : "s"} live right now` : ""}.`
          : "No outings planned yet. Create one to get started."}</p>
      </div>
      <div className="ov-hero-actions">
        <Link className="ov-btn ov-btn-light" to="/admin/outings">+ Create outing</Link>
        <Link className="ov-btn ov-btn-ghost" to="/admin/live-map"><Icon name="pin" size={16} />Live map</Link>
      </div>
    </section>

    {error && <div className="notice notice-error admin-error" role="alert">{error}</div>}

    <div className="ov-tiles">{tiles.map(([label, value, icon, tone, to]) => <Link className={`ov-tile tone-${tone}`} to={to} key={label}>
      <span className="ov-tile-icon"><Icon name={icon} /></span>
      <span className="ov-tile-text"><strong>{loading ? "—" : value}</strong><small>{label}</small></span>
      {tone === "live" && stats.sharing > 0 && <i className="live-dot" />}
    </Link>)}</div>

    <div className="ov-columns">
      <section className="ov-card ov-next">
        <div className="ov-card-head"><h2>Next outing</h2>{next && <span className="ov-when">{whenLabel(next.date)}</span>}</div>
        {loading ? <p className="ov-empty">Loading…</p> : next ? <>
          <div className="ov-next-main">
            <div className="ov-datebox"><b>{parseDay(next.date)?.getDate()}</b><span>{parseDay(next.date)?.toLocaleDateString([], { month: "short" })}</span></div>
            <div className="ov-next-text"><strong>{next.name}</strong><span><Icon name="pin" size={14} />{next.destination || "No destination yet"}</span></div>
          </div>
          <div className="ov-next-facts">
            <div><Icon name="people" size={16} /><b>{count(next.attendees)}</b><small>coming</small></div>
            <div><Icon name="car" size={16} /><b>{carsByOuting.get(next.id) || 0}{count(next.cars) ? ` / ${count(next.cars)}` : ""}</b><small>cars set up</small></div>
            <div><Icon name="calendar" size={16} /><b>{parseDay(next.date)?.toLocaleDateString([], { weekday: "short" })}</b><small>{next.date}</small></div>
          </div>
          <div className="ov-next-actions">
            <Link className="ov-btn ov-btn-primary" to={`/admin/outing-preview?outing=${next.id}`}><Icon name="preview" size={16} />Outing preview</Link>
            <Link className="ov-btn ov-btn-outline" to="/admin/assignments"><Icon name="seat" size={16} />Assign cars</Link>
          </div>
        </> : <div className="ov-empty"><p>No upcoming outings.</p><Link to="/admin/outings">Create the first outing →</Link></div>}
      </section>

      <section className="ov-card">
        <div className="ov-card-head"><h2>Upcoming</h2><Link to="/admin/outings">View all →</Link></div>
        {loading ? <p className="ov-empty">Loading…</p> : upcoming.length ? <ul className="ov-list">{upcoming.slice(0, 5).map((outing) => <li key={outing.id}>
          <Link to={`/admin/outing-preview?outing=${outing.id}`}>
            <span className="ov-mini-date"><b>{parseDay(outing.date)?.getDate()}</b>{parseDay(outing.date)?.toLocaleDateString([], { month: "short" })}</span>
            <span className="ov-list-text"><strong>{outing.name}</strong><small>{outing.destination || "No destination yet"}</small></span>
            <span className="ov-list-when">{whenLabel(outing.date)}</span>
          </Link></li>)}</ul> : <p className="ov-empty">Nothing planned yet.</p>}
        {finished.length > 0 && <>
          <div className="ov-card-head ov-sub-head"><h3>Recently finished</h3></div>
          <ul className="ov-list ov-list-done">{finished.map((outing) => <li key={outing.id}><Link to="/admin/outings">
            <span className="ov-mini-date"><b>{parseDay(outing.date)?.getDate()}</b>{parseDay(outing.date)?.toLocaleDateString([], { month: "short" })}</span>
            <span className="ov-list-text"><strong>{outing.name}</strong><small>{outing.destination || "—"}</small></span>
            <span className="ov-done-tag">✓ Done</span></Link></li>)}</ul>
        </>}
      </section>
    </div>

    <section className="ov-shortcuts">
      <Link to="/admin/employees"><span className="tone-green"><Icon name="people" /></span><strong>Employees</strong><small>Add people, set access</small></Link>
      <Link to="/admin/vehicles"><span className="tone-blue"><Icon name="car" /></span><strong>Cars</strong><small>Seats, numbers, photos</small></Link>
      <Link to="/admin/assignments"><span className="tone-teal"><Icon name="seat" /></span><strong>Assign cars</strong><small>Captains and passengers</small></Link>
      <Link to="/admin/live-map"><span className="tone-live"><Icon name="pin" /></span><strong>Live tracking</strong><small>See cars on the map</small></Link>
    </section>
  </div>;
}
