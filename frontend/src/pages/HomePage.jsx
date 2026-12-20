import { useEffect, useState } from "react";
import { Link } from "react-router";
import { apiRequest } from "../api/client.js";
import { useAuth } from "../auth/AuthContext.jsx";

const roleNames = { admin: "Administrator", driver: "Captain", employee: "Employee" };

export default function HomePage() {
  const { user, signOut } = useAuth();
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(user.role !== "admin");
  const [error, setError] = useState("");

  useEffect(() => {
    if (user.role === "admin") return;
    let mounted = true;
    apiRequest("/assignments/my-outing/")
      .then((result) => { if (mounted) setTrips(result); })
      .catch((requestError) => { if (mounted) setError(requestError.message); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [user.role]);

  return (
    <main className="app-shell">
      <header className="app-topbar">
        <Link className="brand" to="/"><span className="brand-mark">O</span><span>outingmate</span></Link>
        <div className="topbar-user">
          <span className="avatar">{user.name?.slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{user.name}</span>
          <button className="text-button" onClick={signOut}>Sign out</button>
        </div>
      </header>
      <section className="dashboard-wrap">
        <div className="welcome-row">
          <div><span className="eyebrow">{roleNames[user.role] || "OutingMate"} PORTAL</span>
            <h1>Hello, {user.name?.split(" ")[0] || "there"}</h1>
            <p className="muted">Here is what is happening with your outing.</p></div>
          {user.role === "employee" && <Link className="map-shortcut" to="/employee/map">View live map</Link>}
          <span className={`role-pill role-${user.role}`}>{roleNames[user.role] || user.role}</span>
        </div>

        {user.role === "admin" ? (
          <section className="empty-panel admin-welcome"><span className="eyebrow">ADMIN WORKSPACE</span>
            <h2>Your outing operations start here.</h2>
            <p>Manage employees, cars, and outings from the admin workspace.</p>
            <Link className="map-shortcut admin-map-shortcut" to="/admin/live-map">Open live car map</Link>
          </section>
        ) : loading ? (
          <section className="empty-panel"><span className="spinner spinner-dark" /><p>Loading your trip...</p></section>
        ) : error ? (
          <section className="notice notice-error" role="alert">{error}</section>
        ) : trips.length ? (
          <div className="trip-list">
            {trips.map((trip) => <article className="trip-card" key={trip.outing.id}>
              <div className="trip-card-head">
                <div><span className="eyebrow">{trip.outing.date}</span><h2>{trip.outing.name}</h2></div>
                <span className={`status-pill status-${trip.trip_status}`}>{trip.trip_status.replaceAll("_", " ")}</span>
              </div>
              <div className="trip-route"><span className="route-small-dot" /><div><small>DESTINATION</small><strong>{trip.outing.destination}</strong></div></div>
              <div className="trip-details">
                <div><small>CAR</small><strong>{trip.vehicle.name}</strong></div>
                <div><small>CAPTAIN</small><strong>{trip.driver.name}</strong></div>
                <div><small>DEPARTURE</small><strong>{new Date(trip.outing.departure_time).toLocaleString()}</strong></div>
              </div>
              {trip.passengers.length > 0 && <div className="passenger-line"><span>TRAVELLING WITH</span>{trip.passengers.map((passenger) => passenger.name).join(", ")}</div>}
              {trip.latest_location && <p className="location-note">Last location received {new Date(trip.latest_location.recorded_at).toLocaleTimeString()}.</p>}
            </article>)}
          </div>
        ) : (
          <section className="empty-panel"><span className="eyebrow">NO TRIP ASSIGNED</span>
            <h2>Your outing details will appear here.</h2>
            <p>When an outing is assigned to you, you will see your car, pickup information, and trip status here.</p>
          </section>
        )}
        <div className="dashboard-foot"><span>OUTINGMATE</span><span>Thoughtful trips, from pickup to return.</span></div>
      </section>
    </main>
  );
}
