import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { MapContainer, Marker, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "../live-map.css";
import { apiRequest, getStoredSession } from "../api/client.js";
import { useAuth } from "../auth/AuthContext.jsx";

const DEFAULT_CENTER = [12.9716, 77.5946];
const WS_PROTOCOL = window.location.protocol === "https:" ? "wss" : "ws";
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL || `${WS_PROTOCOL}://${window.location.hostname}:8001/ws`).replace(/\/$/, "");
const carIcon = L.divIcon({ className: "map-car-icon", html: "<span>🚐</span>", iconSize: [38, 38], iconAnchor: [19, 19] });
// Grey marker for a car whose driver turned location off, labelled with when it was last seen.
function shortTime(value) {
  if (!value) return "";
  const date = new Date(value);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}
const lastSeenIcon = (recordedAt) => L.divIcon({
  className: "map-car-icon map-car-off",
  html: `<span>🚐</span><em>Last seen ${shortTime(recordedAt)}</em>`,
  iconSize: [38, 38], iconAnchor: [19, 19],
});
const pickupIcon = L.divIcon({ className: "map-pickup-icon", html: "<span>●</span>", iconSize: [24, 24], iconAnchor: [12, 12] });

function normalizeRows(trackingRows, assignments = [], outingMap = new Map(), vehicleMap = new Map(), driverMap = new Map()) {
  const byAssignment = new Map(trackingRows.map((row) => [row.outing_vehicle, row]));
  return assignments.map((assignment) => {
    const tracked = byAssignment.get(assignment.id);
    const outing = outingMap.get(assignment.outing);
    const vehicle = vehicleMap.get(assignment.vehicle);
    const driver = driverMap.get(assignment.driver);
    return {
      ...(tracked || {}),
      outing_vehicle: assignment.id,
      outing_id: assignment.outing,
      outing_name: tracked?.outing_name || outing?.name || `Outing ${assignment.outing}`,
      vehicle: tracked?.vehicle || vehicle?.name || `Car ${assignment.vehicle}`,
      driver: tracked?.driver || [driver?.first_name, driver?.last_name].filter(Boolean).join(" ") || "Driver assigned",
      status: tracked?.status || "not_started",
      location: tracked?.location || null,
    };
  });
}

function BoundsUpdater({ coordinates }) {
  const map = useMap();
  const key = coordinates.map(([lat, lng]) => `${lat}:${lng}`).join("|");
  useEffect(() => {
    if (coordinates.length === 1) map.setView(coordinates[0], Math.max(map.getZoom(), 14));
    else if (coordinates.length > 1) map.fitBounds(coordinates, { padding: [42, 42], maxZoom: 15 });
  }, [key, map]);
  return null;
}

function asPosition(location) {
  if (!location) return null;
  const lat = Number(location.latitude);
  const lng = Number(location.longitude);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
}

function formatTimestamp(value) {
  if (!value) return "No location received";
  return new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export default function LiveMapPage() {
  const { user, signOut } = useAuth();
  // An admin opening the map from "My ride" gets the same single-car view as an employee.
  const rideView = useLocation().pathname.startsWith("/admin/my-ride");
  const isAdmin = user.role === "admin" && !rideView;
  const ridePath = user.role === "admin" ? "/admin/my-ride" : "/employee";
  const [rows, setRows] = useState([]);
  const [pickups, setPickups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [liveOutings, setLiveOutings] = useState(new Set());
  const socketSetRef = useRef(new Set());
  const navigate = useNavigate();

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const trackingPromise = apiRequest("/tracking/latest/");
      if (isAdmin) {
        const [assignments, outings, vehicles, drivers, tracking] = await Promise.all([
          apiRequest("/assignments/vehicle/"), apiRequest("/outings/"),
          apiRequest("/vehicles/"), apiRequest("/drivers/"), trackingPromise,
        ]);
        const outingMap = new Map(outings.map((item) => [item.id, item]));
        const vehicleMap = new Map(vehicles.map((item) => [item.id, item]));
        const driverMap = new Map(drivers.map((item) => [item.id, item]));
        setRows(normalizeRows(tracking, assignments, outingMap, vehicleMap, driverMap));
        setPickups([]);
      } else {
        const [assignments, tracking] = await Promise.all([
          apiRequest("/assignments/my-outing/"), trackingPromise,
        ]);
        const normalized = assignments.map((trip) => ({
          outing_vehicle: trip.outing_vehicle_id,
          outing_id: trip.outing.id,
          outing_name: trip.outing.name,
          vehicle: trip.vehicle.name,
          driver: trip.driver.name,
          status: trip.trip_status,
          location: tracking.find((row) => row.outing_vehicle === trip.outing_vehicle_id)?.location || trip.latest_location || null,
        }));
        setRows(normalized);
        setPickups(assignments.flatMap((trip) => trip.passengers
          .filter((passenger) => passenger.pickup_latitude && passenger.pickup_longitude)
          .map((passenger) => ({
            name: passenger.name,
            address: passenger.pickup_address,
            position: [Number(passenger.pickup_latitude), Number(passenger.pickup_longitude)],
          }))));
      }
    } catch (requestError) {
      setError(requestError.message || "Map information could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { load(); }, [load]);

  const outingKey = useMemo(() => [...new Set(rows.map((row) => row.outing_id))].sort((a, b) => a - b).join(","), [rows]);

  useEffect(() => {
    const outingIds = outingKey ? outingKey.split(",").map(Number) : [];
    if (!outingIds.length) return undefined;
    let active = true;
    const sockets = new Set();
    const reconnectTimers = new Set();
    const connected = new Set();

    const connect = async (outingId) => {
      if (!active) return;
      let session = getStoredSession();
      if (!session?.access) return;
      const socket = new WebSocket(`${WS_BASE_URL}/outings/${outingId}/?access_token=${encodeURIComponent(session.access)}`);
      sockets.add(socket);
      socketSetRef.current.add(socket);
      socket.onopen = () => {
        connected.add(outingId);
        setLiveOutings(new Set(connected));
      };
      socket.onmessage = (message) => {
        try {
          const payload = JSON.parse(message.data);
          const updates = payload.type === "initial_locations" ? payload.locations : payload.type === "location" ? [payload.location] : [];
          if (!updates.length) return;
          setRows((current) => current.map((row) => {
            const update = updates.find((item) => item.outing_vehicle === row.outing_vehicle);
            return update ? { ...row, ...update } : row;
          }));
        } catch {
          // Ignore malformed socket frames and keep the map connection alive.
        }
      };
      socket.onclose = () => {
        sockets.delete(socket);
        socketSetRef.current.delete(socket);
        connected.delete(outingId);
        if (active) {
          setLiveOutings(new Set(connected));
          const timer = window.setTimeout(async () => {
            reconnectTimers.delete(timer);
            try {
              await apiRequest("/tracking/latest/"); // Refreshes an expired access token if needed.
            } catch {
              return;
            }
            if (active) connect(outingId);
          }, 2500);
          reconnectTimers.add(timer);
        }
      };
      socket.onerror = () => socket.close();
    };

    outingIds.forEach(connect);
    return () => {
      active = false;
      reconnectTimers.forEach((timer) => window.clearTimeout(timer));
      sockets.forEach((socket) => socket.close());
      socketSetRef.current.clear();
      connected.clear();
      setLiveOutings(new Set());
    };
  }, [outingKey]);

  // Employees only see cars whose driver is currently sharing; admins also see last known positions.
  // Employees can only follow a car while its driver shares location: once it is off, go back to the trip screen.
  const anyLive = rows.some((row) => row.status === "active");
  useEffect(() => {
    if (isAdmin || loading || error || anyLive) return;
    navigate(ridePath, { replace: true, state: { mapClosed: true } });
  }, [isAdmin, loading, error, anyLive, navigate, ridePath]);

  // Only cars whose driver is sharing right now get a marker; the admin list still shows every car.
  const liveRows = rows.filter((row) => asPosition(row.location) && row.status === "active");
  // Admins also see where cars with location off were last seen (grey markers).
  const lastSeenRows = isAdmin ? rows.filter((row) => asPosition(row.location) && row.status !== "active") : [];
  const coordinates = [...liveRows, ...lastSeenRows].map((row) => asPosition(row.location)).concat(pickups.map((pickup) => pickup.position));
  const center = coordinates[0] || DEFAULT_CENTER;
  const activeCount = rows.filter((row) => row.status === "active").length;
  const backPath = isAdmin ? "/admin" : ridePath;

  return (
    <main className="app-shell">
      <header className="app-topbar">
        <Link className="brand" to={backPath}><span className="brand-mark">O</span><span>outingmate</span></Link>
        <div className="topbar-user"><span className="avatar">{user.name?.slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{user.name}</span><button className="text-button" onClick={signOut}>Sign out</button></div>
      </header>
      <section className="dashboard-wrap map-page-wrap">
        <div className="map-page-heading">
          <div><Link className="back-link back-button" to={backPath}><span aria-hidden="true">←</span> {isAdmin ? "Back to admin panel" : "Back"}</Link>
            {isAdmin && <span className="eyebrow">OPERATIONS</span>}
            <h1>{isAdmin ? "Live car map" : "Live location"}</h1>
            {isAdmin && <p className="muted">See assigned cars and follow active trips.</p>}</div>
          <div className="map-heading-actions">
            <div className={`connection-pill ${liveOutings.size ? "connection-live" : ""}`}><span />{liveOutings.size ? "Live" : "Connecting"}</div>
            {!isAdmin && <button className="map-refresh-small" onClick={load} disabled={loading} aria-label="Refresh">{loading ? "…" : "↻"}</button>}
          </div>
        </div>

        {error && <div className="notice notice-error map-error" role="alert">{error}</div>}
        {isAdmin && <div className="map-stats">
          <div><small>{isAdmin ? "ASSIGNED CARS" : "YOUR CAR"}</small><strong>{rows.length}</strong></div>
          <div><small>LOCATION ON</small><strong>{activeCount}</strong></div>
          <div><small>LOCATION OFF</small><strong>{rows.length - activeCount}</strong></div>
          <div className="map-refresh"><button onClick={load} disabled={loading}>{loading ? "Updating…" : "↻ Refresh"}</button></div>
        </div>}

        <div className={`map-content-grid${isAdmin ? "" : " map-only"}`}>
          <section className="map-frame" aria-label="Live car locations map">
            {loading && !rows.length ? <div className="map-loading"><span className="spinner spinner-dark" /> Loading map…</div> :
              <MapContainer center={center} zoom={12} scrollWheelZoom className="leaflet-map">
                <TileLayer
                  attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                  url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                  maxZoom={19}
                />
                <BoundsUpdater coordinates={coordinates} />
                {liveRows.map((row) => <Marker key={`vehicle-${row.outing_vehicle}`} position={asPosition(row.location)} icon={carIcon}>
                  <Popup><div className="map-popup"><strong>{row.vehicle}</strong><span>{row.outing_name}</span><span>Driver: {row.driver}</span><span className="popup-status">{row.status === "active" ? "Location on" : "Location off · last seen"}</span><small>{formatTimestamp(row.location?.recorded_at)}</small></div></Popup>
                </Marker>)}
                {lastSeenRows.map((row) => <Marker key={`last-${row.outing_vehicle}`} position={asPosition(row.location)} icon={lastSeenIcon(row.location?.recorded_at)} zIndexOffset={-500}>
                  <Popup><div className="map-popup"><strong>{row.vehicle}</strong><span>{row.outing_name}</span><span>Driver: {row.driver}</span><span className="popup-status popup-status-off">Location off · last seen here</span><small>{formatTimestamp(row.location?.recorded_at)}</small></div></Popup>
                </Marker>)}
                {pickups.map((pickup, index) => <Marker key={`pickup-${index}`} position={pickup.position} icon={pickupIcon}>
                  <Popup><div className="map-popup"><strong>Pickup · {pickup.name}</strong><span>{pickup.address}</span></div></Popup>
                </Marker>)}
              </MapContainer>}
            {!loading && !liveRows.length && !lastSeenRows.length && <div className="map-empty-overlay"><span className="map-empty-mark">⌖</span>
              <strong>{isAdmin ? "No car is sharing location" : "No live location yet"}</strong><span>{isAdmin ? "A car appears here when its driver turns live location on." : "The car marker appears when your driver starts sharing GPS."}</span></div>}
            <div className="map-legend"><span className="legend-car">🚐</span> Car <span className="legend-pickup">●</span> Pickup</div>
          </section>

          {isAdmin && <aside className="map-vehicle-list">
            <div className="map-list-head"><div><span className="eyebrow">ON THIS OUTING</span><h2>Cars</h2></div><span className="vehicle-count">{rows.length}</span></div>
            {rows.length ? rows.map((row) => <div className="map-vehicle-row" key={row.outing_vehicle}>
              <span className={`vehicle-list-icon ${row.status === "active" ? "vehicle-icon-active" : ""}`}>🚐</span>
              <div className="vehicle-row-info"><strong>{row.vehicle}</strong><span>{row.driver}</span><small>{row.outing_name}</small>
                <small>{row.status === "active" ? (row.location ? `Live · updated ${formatTimestamp(row.location.recorded_at)}` : "Location on · waiting for GPS") : row.location ? `Location off · last seen ${formatTimestamp(row.location.recorded_at)}` : "Location off"}</small></div>
              <span className={`vehicle-dot vehicle-dot-${row.status === "active" ? "active" : "not_started"}`} title={row.status === "active" ? "Location on" : "Location off"} />
            </div>) : <div className="vehicle-list-empty">{loading ? "Loading assigned cars…" : "No cars are assigned to your outing yet."}</div>}
            <div className="map-browser-note">Drivers may need to keep their screen awake. Mobile browsers can pause GPS while running in the background.</div>
          </aside>}
        </div>
        {isAdmin && <div className="dashboard-foot"><span>OUTINGMATE</span><span>Map tiles © OpenStreetMap contributors</span></div>}
      </section>
    </main>
  );
}

