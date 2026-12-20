import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { apiRequest, getStoredSession } from "../api/client.js";
import { useAuth } from "../auth/AuthContext.jsx";
import { clockTime, directionsUrl, isPaused, toPoint, useNow } from "../lib/tracking.js";
import ArrivalEstimate from "../components/ArrivalEstimate.jsx";
import "../employee.css";
import "../live-map.css";

const WS_PROTOCOL = window.location.protocol === "https:" ? "wss" : "ws";
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL || `${WS_PROTOCOL}://${window.location.hostname}:8001/ws`).replace(/\/$/, "");

// Soft pastel initials so each person is easy to tell apart.
const PASTELS = [["#cdeadf", "#1d6b55"], ["#d6e2f7", "#2f4f8c"], ["#f6dcc8", "#8f4f1f"], ["#e4d8f4", "#5b3d8a"], ["#f6d9e1", "#8f3a55"], ["#dcebcb", "#456b1f"]];
function pastel(name = "") {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) % 997;
  const [background, color] = PASTELS[hash % PASTELS.length];
  return { background, color };
}

function timeLabel(value) {
  return value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—";
}

// My place in the driver's planned pickup order, for the arrival estimate.
function routeOf(trip) {
  const mine = trip.my_pickup;
  if (!mine?.route_order) return null;
  const stopsBefore = trip.passengers.filter((row) => row.pickup_status === "waiting" && row.route_order && row.route_order < mine.route_order).length;
  return { etaMinutes: mine.route_eta_minutes, distanceKm: mine.route_distance_km, updatedAt: mine.route_updated_at, stopsBefore };
}

export default function EmployeeDashboard() {
  const { user, signOut } = useAuth();
  // Admins open this page as "My ride" from the admin panel.
  const isAdmin = user.role === "admin";
  const homePath = isAdmin ? "/admin" : "/employee";
  const mapPath = isAdmin ? "/admin/my-ride/map" : "/employee/map";
  const location = useLocation();
  const now = useNow(5000);
  const [mapClosed, setMapClosed] = useState(Boolean(location.state?.mapClosed));
  useEffect(() => {
    if (!mapClosed) return undefined;
    window.history.replaceState({}, ""); // do not show the message again after a refresh
    const timer = window.setTimeout(() => setMapClosed(false), 6000);
    return () => window.clearTimeout(timer);
  }, [mapClosed]);
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [connectedOutings, setConnectedOutings] = useState(new Set());
  const [captainOf, setCaptainOf] = useState([]); // cars this person is captain of
  const [waitBusy, setWaitBusy] = useState(null);
  const shortTime = (value) => (value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");
  // "I'm at the pickup point": tells the captain this employee is already waiting (tap again to undo).
  async function toggleWaiting(trip) {
    const pickup = trip.my_pickup;
    if (!pickup) return;
    setWaitBusy(pickup.pickup_id); setError("");
    try {
      const result = await apiRequest(`/pickups/${pickup.pickup_id}/waiting/`, { method: "POST", body: JSON.stringify({ waiting: !pickup.passenger_waiting_since }) });
      setTrips((current) => current.map((item) => item.my_pickup?.pickup_id !== pickup.pickup_id ? item
        : { ...item, my_pickup: { ...item.my_pickup, passenger_waiting_since: result.passenger_waiting_since } }));
    } catch (requestError) { setError(requestError.message || "Could not tell your captain. Try again."); }
    finally { setWaitBusy(null); }
  }

  // quiet: refresh in the background (e.g. the admin moved a pickup point) without the loading screen.
  const loadTrips = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const all = await apiRequest("/assignments/my-outing/");
      setTrips(all.filter((trip) => trip.my_role !== "captain"));
      setCaptainOf(all.filter((trip) => trip.my_role === "captain"));
    }
    catch (requestError) { setError(requestError.message || "Your outing details could not be loaded."); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { loadTrips(); }, [loadTrips]);
  // Fallback for missed live messages (e.g. the admin made this person captain): check every 20 s.
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") loadTrips(true); }, 20000);
    return () => window.clearInterval(timer);
  }, [loadTrips]);
  const outingKey = useMemo(() => [...new Set(trips.map((trip) => trip.outing.id))].sort((a, b) => a - b).join(","), [trips]);

  useEffect(() => {
    const ids = outingKey ? outingKey.split(",").map(Number) : [];
    if (!ids.length) return undefined;
    let mounted = true;
    const sockets = new Set();
    const reconnects = new Set();
    const connected = new Set();

    const connect = (outingId) => {
      if (!mounted) return;
      const session = getStoredSession();
      if (!session?.access) return;
      const socket = new WebSocket(`${WS_BASE_URL}/outings/${outingId}/?access_token=${encodeURIComponent(session.access)}`);
      sockets.add(socket);
      socket.onopen = () => { connected.add(outingId); setConnectedOutings(new Set(connected)); };
      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data.type === "pickup" && data.pickup) {
            const { pickup_id: pickupId, pickup_status: pickupStatus } = data.pickup;
            setTrips((current) => current.map((trip) => ({
              ...trip,
              my_pickup: trip.my_pickup?.pickup_id === pickupId ? { ...trip.my_pickup, pickup_status: pickupStatus } : trip.my_pickup,
              passengers: trip.passengers.map((row) => row.pickup_id === pickupId ? { ...row, pickup_status: pickupStatus } : row),
            })));
            return;
          }
          if (data.type === "pickups_changed") {
            loadTrips(true);
            return;
          }
          if (data.type === "route") {
            // The driver's phone re-planned the pickup order.
            const stops = new Map((data.route?.stops || []).map((stop) => [stop.pickup_id, stop]));
            setTrips((current) => current.map((trip) => trip.outing_vehicle_id !== data.route?.outing_vehicle ? trip : {
              ...trip,
              passengers: trip.passengers.map((row) => ({ ...row, route_order: stops.get(row.pickup_id)?.route_order ?? null })),
              my_pickup: trip.my_pickup ? { ...trip.my_pickup, ...(stops.get(trip.my_pickup.pickup_id) || { route_order: null, route_eta_minutes: null, route_distance_km: null, route_updated_at: null }) } : trip.my_pickup,
            }));
            return;
          }
          const updates = data.type === "initial_locations" ? data.locations : data.type === "location" ? [data.location] : [];
          if (!updates.length) return;
          setTrips((current) => current.map((trip) => {
            const update = updates.find((row) => row.outing_vehicle === trip.outing_vehicle_id);
            if (!update) return trip;
            // Note when a pushed location arrived, so a phone that goes quiet shows as paused.
            const moved = data.type === "location" && update.location && update.location?.recorded_at !== trip.latest_location?.recorded_at;
            return { ...trip, trip_status: update.status, latest_location: update.location, receivedAt: moved ? Date.now() : trip.receivedAt };
          }));
        } catch { /* Ignore invalid frames and keep the connection open. */ }
      };
      socket.onclose = () => {
        sockets.delete(socket);
        connected.delete(outingId);
        if (!mounted) return;
        setConnectedOutings(new Set(connected));
        const timer = window.setTimeout(async () => {
          reconnects.delete(timer);
          try { await apiRequest("/tracking/latest/"); }
          catch { return; }
          if (mounted) connect(outingId);
        }, 2500);
        reconnects.add(timer);
      };
      socket.onerror = () => socket.close();
    };

    ids.forEach(connect);
    return () => {
      mounted = false;
      reconnects.forEach((timer) => window.clearTimeout(timer));
      sockets.forEach((socket) => socket.close());
      connected.clear();
      setConnectedOutings(new Set());
    };
  }, [outingKey]);

  // A captain who isn't riding in any car goes straight to the captain screen.
  if (!loading && captainOf.length && !trips.length) return <Navigate to="/driver" replace />;

  return <main className="app-shell">
    <header className="app-topbar"><Link className="brand" to={homePath}><span className="brand-mark">O</span><span>outingmate</span></Link>
      <div className="topbar-user"><span className="avatar">{user.name?.slice(0, 1).toUpperCase()}</span><span className="user-name">{user.name}</span>
        {isAdmin ? <Link className="back-link back-button topbar-back" to="/admin"><span aria-hidden="true">←</span> Admin panel</Link> : <button className="text-button" onClick={signOut}>Sign out</button>}</div></header>
    <section className="dashboard-wrap employee-wrap">
      <h1 className="driver-page-title">Your trip details</h1>
      {mapClosed && <div className="notice employee-map-closed" role="status">The captain turned off live location, so the map was closed.<button onClick={() => setMapClosed(false)} aria-label="Dismiss">×</button></div>}
      {error && <div className="notice notice-error employee-error" role="alert">{error}</div>}
      {captainOf.map((trip) => <section key={trip.outing_vehicle_id} className="captain-box">
        <div className="captain-card">
          <span className="captain-card-icon" aria-hidden="true">🚐</span>
          <span><strong>You are the captain of {trip.vehicle.name}</strong><small>{trip.outing.name} · {trip.outing.date} · {trip.passengers.length} passenger{trip.passengers.length === 1 ? "" : "s"}
            {trip.trip_status === "active" ? " · sharing live location" : ""}</small></span>
          <Link to="/driver"><b>{trip.trip_status === "active" ? "Open captain screen" : "Share live location"} →</b></Link>
        </div>
        {/* Who this captain picks up, in the planned order when there is one. */}
        {trip.passengers.length ? <ol className="captain-pickups">
          {[...trip.passengers].sort((a, b) => (a.route_order || 99) - (b.route_order || 99) || a.name.localeCompare(b.name)).map((passenger) => <li key={passenger.pickup_id}
            className={passenger.pickup_status !== "waiting" ? "is-done" : ""}>
            <span className="captain-pickup-name">{passenger.name}</span>
            <span className="captain-pickup-where">{passenger.pickup_address || "No pickup point yet"}{passenger.pickup_time ? ` · ${new Date(passenger.pickup_time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</span>
            <span className="captain-pickup-status">{passenger.pickup_status.replaceAll("_", " ")}</span>
          </li>)}
        </ol> : <p className="captain-pickups-empty">No passengers in your car yet.</p>}
      </section>)}
      {loading ? <section className="empty-panel"><span className="spinner spinner-dark" /><p>Loading your outing…</p></section> : trips.length ? <div className="employee-trip-list">
        {trips.map((trip) => <article className="employee-trip-card" key={trip.outing.id}>
          <div className="employee-trip-head"><div><span className="eyebrow">{trip.outing.date}{trip.outing.departure_time ? ` · DEPARTURE ${new Date(trip.outing.departure_time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}</span>
            <h2>{trip.outing.name}</h2>{trip.outing.destination && <p>{trip.outing.destination} <a className="dest-navigate" href={directionsUrl(trip.outing.destination_latitude, trip.outing.destination_longitude, trip.outing.destination)} target="_blank" rel="noreferrer"><svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M3 9.5 17 3l-6.5 14-1.8-5.7L3 9.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>Navigate</a></p>}</div>
            <div className="employee-trip-status">
              {trip.trip_status === "active"
                ? <Link className="map-shortcut is-live" to={mapPath}><i className="live-dot" />Track your captain <span className="map-shortcut-arrow"><svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M5 11 11 5M6 5h5v5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span></Link>
                : null}</div>
          </div>
          <div className="employee-trip-columns">
            <section className="employee-pickup-card"><div className="employee-section-title pickup-ready-title"><h3>Be ready at your stop</h3></div>
              {trip.my_pickup?.pickup_status === "waiting" && trip.my_pickup.captain_waiting_since && <div className="wait-banner is-captain" role="status">
                <span aria-hidden="true">🚐</span><div><strong>{trip.driver.name} is at your pickup point, waiting for you</strong><small>Since {shortTime(trip.my_pickup.captain_waiting_since)} · {trip.vehicle.name}</small></div></div>}

              <div className="employee-section-title pickup-location-row"><span className="employee-section-icon"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /><circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg></span><div><span className="eyebrow">YOUR PICKUP</span>{trip.my_pickup ? <address>{trip.my_pickup.pickup_address || "Pickup point not set yet"}</address> : <p className="pickup-missing">Your pickup location hasn’t been added yet. Please check with your outing admin.</p>}</div></div>
              {trip.trip_status === "active" && trip.my_pickup?.pickup_status === "waiting" && !isPaused(trip.trip_status, trip.latest_location, trip.receivedAt, now) &&
                <ArrivalEstimate carPoint={toPoint(trip.latest_location?.latitude, trip.latest_location?.longitude)} pickupPoint={toPoint(trip.my_pickup.pickup_latitude, trip.my_pickup.pickup_longitude)} route={routeOf(trip)} />}
              {trip.my_pickup && <div className={`employee-pickup-footer${trip.my_pickup.pickup_time ? "" : " no-time"}`}>{trip.my_pickup.pickup_time && <div><small>PICKUP TIME</small><strong>{timeLabel(trip.my_pickup.pickup_time)}</strong></div>}
                  {trip.my_pickup.pickup_status === "waiting"
                    ? <button type="button" className={`wait-pill${trip.my_pickup.passenger_waiting_since ? " is-on" : ""}`}
                        onClick={() => toggleWaiting(trip)} disabled={waitBusy === trip.my_pickup.pickup_id}
                        title={trip.my_pickup.passenger_waiting_since ? "Tap to undo" : `Tap when you are at the pickup point to tell ${trip.driver.name.split(" ")[0]}`}>
                        {trip.my_pickup.passenger_waiting_since
                          ? `⏳ Waiting for captain · ${trip.driver.name.split(" ")[0]} knows · since ${shortTime(trip.my_pickup.passenger_waiting_since)}`
                          : "Waiting for captain · tap when you're here"}</button>
                    : <span className={`admin-status pickup-${trip.my_pickup.pickup_status}`}>{trip.my_pickup.pickup_status.replaceAll("_", " ")}</span>}</div>}
            </section>
            <section className="employee-trip-details"><div className="employee-section-title"><span className="employee-section-icon vehicle-section-icon"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 16v-4.5l1.7-4.2A2 2 0 0 1 8.6 6h6.8a2 2 0 0 1 1.9 1.3l1.7 4.2V16M5 16h14M5 16v2m14-2v2M4 11.5h16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /><circle cx="8" cy="13.7" r="1" fill="currentColor" /><circle cx="16" cy="13.7" r="1" fill="currentColor" /></svg></span><div><span className="eyebrow">YOUR RIDE</span><h3>{trip.vehicle.name}</h3></div></div>

            </section>
          </div>
          <section className="fellow-passengers"><div className="employee-section-title"><span className="eyebrow">TRAVELLING WITH YOU</span><span className="passenger-count">{trip.passengers.length + 1}</span></div>
            <div className="fellow-list"><span className="fellow-chip fellow-driver"><i>{trip.driver.name?.slice(0, 1).toUpperCase()}</i>{trip.driver.name}<b>CAPTAIN</b></span>{trip.passengers.map((passenger, index) => <span className={`fellow-chip${passenger.is_self ? " fellow-self" : ""}`} key={`${passenger.name}-${index}`}>
              <i style={passenger.is_self ? undefined : pastel(passenger.name)}>{passenger.name?.slice(0, 1).toUpperCase()}</i>{passenger.name}{passenger.is_self && <b>YOU</b>}</span>)}</div>
          </section>
          {trip.trip_status === "active" && <div className={`employee-live-footer${isPaused(trip.trip_status, trip.latest_location, trip.receivedAt, now) && trip.latest_location ? " is-paused" : ""}`}><span className={trip.trip_status === "active" ? "live-dot" : ""} />
            {trip.trip_status === "active" ? (!trip.latest_location ? "Your captain is live. Waiting for the first location…" : isPaused(trip.trip_status, trip.latest_location, trip.receivedAt, now) ? `Captain's location paused · last update ${clockTime(trip.latest_location.recorded_at)}. Waiting for the captain…` : `Live · location updated ${timeLabel(trip.latest_location.recorded_at)}`) : ""}</div>}
        </article>)}
      </div> : captainOf.length ? null : <section className="empty-panel"><div className="empty-icon">↗︎</div><span className="eyebrow">NO TRIP ASSIGNED</span>
        <h2>Your outing details will appear here.</h2><p>When your admin assigns you to an outing, you’ll find your pickup and ride details here.</p></section>}
    </section>
  </main>;
}


