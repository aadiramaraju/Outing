import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "../live-map.css";
import { apiRequest, getStoredSession } from "../api/client.js";
import { useAuth } from "../auth/AuthContext.jsx";
import { clockTime, distanceKm, isPaused, toPoint, useNow } from "../lib/tracking.js";
import ArrivalEstimate from "../components/ArrivalEstimate.jsx";

const DEFAULT_CENTER = [12.9716, 77.5946];
const WS_PROTOCOL = window.location.protocol === "https:" ? "wss" : "ws";
const WS_BASE_URL = (import.meta.env.VITE_WS_BASE_URL || `${WS_PROTOCOL}://${window.location.hostname}:8001/ws`).replace(/\/$/, "");
const carIcon = L.divIcon({ className: "map-car-icon", html: "<span>🚐</span>", iconSize: [38, 38], iconAnchor: [19, 19] });
// Short "2:41 PM" (or "18 Dec, 2:41 PM") label for car markers.
function shortTime(value) {
  if (!value) return "";
  const date = new Date(value);
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
}
// Location is on but the driver's phone stopped sending (screen off, no signal).
const pausedIcon = (recordedAt) => L.divIcon({
  className: "map-car-icon map-car-off map-car-paused",
  html: `<span>🚐</span><em>Signal lost · ${shortTime(recordedAt)}</em>`,
  iconSize: [38, 38], iconAnchor: [19, 19],
});
const myPickupIcon = L.divIcon({ className: "map-pickup-icon map-pickup-mine", html: "<span>📍</span>", iconSize: [30, 30], iconAnchor: [15, 28] });
const pickupIcon = L.divIcon({ className: "map-pickup-icon", html: "<span>●</span>", iconSize: [24, 24], iconAnchor: [12, 12] });

// Admin map: each car has its own colour, used for its marker, its pickup dots and its route line.
const CAR_COLORS = ["#1e88e5", "#f57c00", "#8e24aa", "#e53935", "#00897b", "#6d4c41", "#3949ab", "#c2185b", "#7cb342", "#00acc1"];
// kind: "live" | "paused" | "off"
function colouredCarIcon(kind, color, recordedAt, faded) {
  const label = kind === "paused" ? `<em>Signal lost · ${shortTime(recordedAt)}</em>` : kind === "off" ? `<em>Last seen ${shortTime(recordedAt)}</em>` : "";
  const classes = ["map-car-icon", "map-car-coloured", kind !== "live" && "map-car-off", kind === "paused" && "map-car-paused", faded && "map-faded"].filter(Boolean).join(" ");
  return L.divIcon({ className: classes, html: `<span style="--car:${color}">🚐</span>${label}`, iconSize: [38, 38], iconAnchor: [19, 19] });
}
// Numbered pickup dot in the car's colour; a tick once the employee is picked up.
function colouredPickupIcon(color, number, done, faded) {
  const classes = ["map-pickup-icon", "map-pickup-coloured", done && "is-done", faded && "map-faded"].filter(Boolean).join(" ");
  return L.divIcon({ className: classes, html: `<span style="--car:${color}">${done ? "✓" : number || ""}</span>`, iconSize: [26, 26], iconAnchor: [13, 13] });
}
// Pickup order for one car: the driver's planned order when there is one, else nearest-first from the car.
function orderStops(start, stops) {
  if (stops.length && stops.every((stop) => stop.order)) return [...stops].sort((a, b) => a.order - b.order);
  const left = [...stops];
  const ordered = [];
  let from = start || left[0]?.position;
  while (left.length) {
    let best = 0;
    left.forEach((stop, index) => { if (distanceKm(from, stop.position) < distanceKm(from, left[best].position)) best = index; });
    const [next] = left.splice(best, 1);
    ordered.push(next);
    from = next.position;
  }
  return ordered;
}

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
      driver: tracked?.driver || [driver?.first_name, driver?.last_name].filter(Boolean).join(" ") || "Captain assigned",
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
  const [myRoute, setMyRoute] = useState(null); // my place in the driver's planned pickup order
  const [filterCar, setFilterCar] = useState(""); // admin: show only this car ("" = all cars)
  const [focusCar, setFocusCar] = useState(null); // admin: car tapped in the list; the others fade
  const navigate = useNavigate();

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const trackingPromise = apiRequest("/tracking/latest/");
      if (isAdmin) {
        const [assignments, outings, vehicles, drivers, tracking, passengerRows, employeeRows] = await Promise.all([
          apiRequest("/assignments/vehicle/"), apiRequest("/outings/"),
          apiRequest("/vehicles/"), apiRequest("/drivers/"), trackingPromise,
          apiRequest("/assignments/passenger/"), apiRequest("/employees/"),
        ]);
        const outingMap = new Map(outings.map((item) => [item.id, item]));
        const vehicleMap = new Map(vehicles.map((item) => [item.id, item]));
        const driverMap = new Map(drivers.map((item) => [item.id, item]));
        setRows(normalizeRows(tracking, assignments, outingMap, vehicleMap, driverMap));
        const employeeMap = new Map(employeeRows.map((item) => [item.id, item]));
        const liveAssignmentIds = new Set(assignments.map((item) => item.id));
        setPickups(passengerRows
          .filter((passenger) => liveAssignmentIds.has(passenger.outing_vehicle) && toPoint(passenger.pickup_latitude, passenger.pickup_longitude))
          .map((passenger) => {
            const employee = employeeMap.get(passenger.employee);
            return {
              name: [employee?.first_name, employee?.last_name].filter(Boolean).join(" ") || employee?.username || "Passenger",
              address: passenger.pickup_address, status: passenger.pickup_status, self: false,
              carId: passenger.outing_vehicle, pickupId: passenger.id, order: passenger.route_order || null,
              position: toPoint(passenger.pickup_latitude, passenger.pickup_longitude),
            };
          }));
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
        const ride = assignments.find((trip) => trip.my_pickup?.route_order);
        setMyRoute(ride ? {
          pickupId: ride.my_pickup.pickup_id, etaMinutes: ride.my_pickup.route_eta_minutes, distanceKm: ride.my_pickup.route_distance_km,
          updatedAt: ride.my_pickup.route_updated_at,
          stopsBefore: ride.passengers.filter((row) => row.pickup_status === "waiting" && row.route_order && row.route_order < ride.my_pickup.route_order).length,
        } : (assignments[0]?.my_pickup ? { pickupId: assignments[0].my_pickup.pickup_id } : null));
        setPickups(assignments.flatMap((trip) => trip.passengers
          .filter((passenger) => passenger.pickup_latitude && passenger.pickup_longitude)
          .map((passenger) => ({
            name: passenger.name,
            address: passenger.pickup_address,
            status: passenger.pickup_status,
            self: Boolean(passenger.is_self),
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
  const loadRef = useRef(load);
  loadRef.current = load;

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
          if (payload.type === "pickups_changed") {
            loadRef.current(true);
            return;
          }
          if (payload.type === "route") {
            // Admin map: renumber that car's pickup dots in the driver's new order.
            const order = new Map((payload.route?.stops || []).map((stop) => [stop.pickup_id, stop.route_order]));
            setPickups((current) => current.map((pickup) => pickup.carId && pickup.carId === payload.route?.outing_vehicle
              ? { ...pickup, order: order.get(pickup.pickupId) || null } : pickup));
            setMyRoute((current) => {
              if (!current?.pickupId) return current;
              const stops = payload.route?.stops || [];
              const mine = stops.find((stop) => stop.pickup_id === current.pickupId);
              if (!mine?.route_order) return { pickupId: current.pickupId };
              return {
                pickupId: current.pickupId, etaMinutes: mine.route_eta_minutes, distanceKm: mine.route_distance_km, updatedAt: mine.route_updated_at,
                stopsBefore: stops.filter((stop) => stop.route_order && stop.route_order < mine.route_order).length,
              };
            });
            return;
          }
          const updates = payload.type === "initial_locations" ? payload.locations : payload.type === "location" ? [payload.location] : [];
          if (!updates.length) return;
          // A pushed update has just arrived; the initial snapshot may be old, so it keeps its GPS time.
          const receivedAt = payload.type === "location" ? Date.now() : undefined;
          setRows((current) => current.map((row) => {
            const update = updates.find((item) => item.outing_vehicle === row.outing_vehicle);
            if (!update) return row;
            const moved = update.location && update.location?.recorded_at !== row.location?.recorded_at;
            return { ...row, ...update, receivedAt: moved && receivedAt ? receivedAt : row.receivedAt };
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

  const now = useNow(5000);
  const paused = (row) => isPaused(row.status, row.location, row.receivedAt, now);
  // Green markers: location on and updates arriving. Paused: location on but the phone went quiet.
  // Admin: a colour per car, an optional "only this car" filter, and a tapped car to focus on.
  const colorOf = useMemo(() => new Map(rows.map((row, index) => [row.outing_vehicle, CAR_COLORS[index % CAR_COLORS.length]])), [rows]);
  const shown = (carId) => !isAdmin || !filterCar || String(carId) === filterCar;
  const faded = (carId) => isAdmin && focusCar !== null && focusCar !== carId;
  const shownRows = rows.filter((row) => shown(row.outing_vehicle));
  const shownPickups = pickups.filter((pickup) => shown(pickup.carId));
  const liveRows = shownRows.filter((row) => asPosition(row.location) && row.status === "active" && !paused(row));
  const pausedRows = shownRows.filter((row) => asPosition(row.location) && row.status === "active" && paused(row));
  // Admins also see where cars with location off were last seen (grey markers).
  const lastSeenRows = isAdmin ? shownRows.filter((row) => asPosition(row.location) && row.status !== "active") : [];
  // Admin: each car's route through its waiting pickups, and the stop numbers shown on the dots.
  const routes = isAdmin ? shownRows.map((row) => {
    const start = asPosition(row.location);
    const stops = orderStops(start, shownPickups.filter((pickup) => pickup.carId === row.outing_vehicle && pickup.status === "waiting"));
    return { carId: row.outing_vehicle, color: colorOf.get(row.outing_vehicle), stops, points: [start, ...stops.map((stop) => stop.position)].filter(Boolean) };
  }) : [];
  const stopNumber = new Map(routes.flatMap((route) => route.stops.map((stop, index) => [stop.pickupId, index + 1])));
  const carNameOf = (carId) => rows.find((row) => row.outing_vehicle === carId)?.vehicle || "Car";
  const inView = (carId) => focusCar === null || carId === focusCar;
  const coordinates = [...liveRows, ...pausedRows, ...lastSeenRows].filter((row) => inView(row.outing_vehicle)).map((row) => asPosition(row.location))
    .concat(shownPickups.filter((pickup) => inView(pickup.carId)).map((pickup) => pickup.position));
  // Employee view: rough arrival time from the live car to my pickup, until I am picked up.
  const myPickup = !isAdmin ? pickups.find((pickup) => pickup.self) : null;
  const showEta = Boolean(myPickup && myPickup.status === "waiting" && liveRows[0]);
  const employeePaused = !isAdmin && !liveRows.length && pausedRows.length ? pausedRows[0] : null;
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
            {!isAdmin && <button className="map-refresh-small" onClick={() => load()} disabled={loading} aria-label="Refresh">{loading ? "…" : "↻"}</button>}
          </div>
        </div>

        {error && <div className="notice notice-error map-error" role="alert">{error}</div>}
        {isAdmin && <div className="map-stats">
          <div><small>{isAdmin ? "ASSIGNED CARS" : "YOUR CAR"}</small><strong>{rows.length}</strong></div>
          <div><small>LOCATION ON</small><strong>{activeCount}</strong></div>
          <div><small>LOCATION OFF</small><strong>{rows.length - activeCount}</strong></div>
          <div className="map-refresh"><button onClick={() => load()} disabled={loading}>{loading ? "Updating…" : "↻ Refresh"}</button></div>
        </div>}

        {isAdmin && rows.length > 0 && <div className="map-toolbar">
          <label className="map-filter"><span>Show</span>
            <select value={filterCar} onChange={(event) => { setFilterCar(event.target.value); setFocusCar(null); }}>
              <option value="">All cars ({rows.length})</option>
              {rows.map((row) => <option key={row.outing_vehicle} value={row.outing_vehicle}>{row.vehicle} · {row.driver}</option>)}
            </select>
          </label>
          {focusCar !== null && <button type="button" className="map-unfocus" onClick={() => setFocusCar(null)}>Show all cars again</button>}
          <span className="map-toolbar-hint">Tap a car in the list to focus on it.</span>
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
                {routes.filter((route) => route.points.length > 1).map((route) => <Polyline key={`route-${route.carId}`} positions={route.points}
                  pathOptions={{ color: route.color, weight: 4, opacity: faded(route.carId) ? 0.12 : 0.75, dashArray: "8 8" }} />)}
                {liveRows.map((row) => <Marker key={`vehicle-${row.outing_vehicle}`} position={asPosition(row.location)}
                  icon={isAdmin ? colouredCarIcon("live", colorOf.get(row.outing_vehicle), null, faded(row.outing_vehicle)) : carIcon}>
                  <Popup><div className="map-popup"><strong>{row.vehicle}</strong><span>{row.outing_name}</span><span>Captain: {row.driver}</span><span className="popup-status">{row.status === "active" ? "Location on" : "Location off · last seen"}</span><small>{formatTimestamp(row.location?.recorded_at)}</small></div></Popup>
                </Marker>)}
                {pausedRows.map((row) => <Marker key={`paused-${row.outing_vehicle}`} position={asPosition(row.location)} icon={isAdmin ? colouredCarIcon("paused", colorOf.get(row.outing_vehicle), row.location?.recorded_at, faded(row.outing_vehicle)) : pausedIcon(row.location?.recorded_at)} zIndexOffset={-200}>
                  <Popup><div className="map-popup"><strong>{row.vehicle}</strong><span>{row.outing_name}</span><span>Captain: {row.driver}</span><span className="popup-status popup-status-off">Signal lost · location is on but not updating</span><small>Last update {formatTimestamp(row.location?.recorded_at)}</small></div></Popup>
                </Marker>)}
                {lastSeenRows.map((row) => <Marker key={`last-${row.outing_vehicle}`} position={asPosition(row.location)} icon={colouredCarIcon("off", colorOf.get(row.outing_vehicle), row.location?.recorded_at, faded(row.outing_vehicle))} zIndexOffset={-500}>
                  <Popup><div className="map-popup"><strong>{row.vehicle}</strong><span>{row.outing_name}</span><span>Captain: {row.driver}</span><span className="popup-status popup-status-off">Location off · last seen here</span><small>{formatTimestamp(row.location?.recorded_at)}</small></div></Popup>
                </Marker>)}
                {shownPickups.map((pickup, index) => <Marker key={`pickup-${index}`} position={pickup.position}
                  icon={pickup.self ? myPickupIcon : isAdmin ? colouredPickupIcon(colorOf.get(pickup.carId), stopNumber.get(pickup.pickupId), pickup.status !== "waiting", faded(pickup.carId)) : pickupIcon}>
                  <Popup><div className="map-popup"><strong>{pickup.self ? "Your pickup" : `Pickup · ${pickup.name}`}</strong>
                    {isAdmin && <span className="popup-car" style={{ "--car": colorOf.get(pickup.carId) }}>{carNameOf(pickup.carId)}{stopNumber.get(pickup.pickupId) ? ` · stop ${stopNumber.get(pickup.pickupId)}` : ""}</span>}
                    <span>{pickup.address}</span>{pickup.status && <small>{pickup.status.replaceAll("_", " ")}</small>}</div></Popup>
                </Marker>)}
              </MapContainer>}
            {showEta && <ArrivalEstimate variant="map" carPoint={asPosition(liveRows[0].location)} pickupPoint={myPickup.position} route={myRoute} />}
            {employeePaused && <div className="map-paused-banner" role="status"><strong>Captain's location paused</strong>
              <span>Last update {clockTime(employeePaused.location?.recorded_at)}. Waiting for the captain… The car moves again as soon as their phone is back on.</span></div>}
            {!loading && !liveRows.length && !pausedRows.length && !lastSeenRows.length && <div className="map-empty-overlay"><span className="map-empty-mark">⌖</span>
              <strong>{isAdmin ? "No car is sharing location" : "No live location yet"}</strong><span>{isAdmin ? "A car appears here when its captain turns live location on." : "The car marker appears when your captain starts sharing GPS."}</span></div>}
            <div className="map-legend"><span className="legend-car">🚐</span> Car <span className="legend-pickup">●</span> Pickup
              {isAdmin && <><span className="legend-route" /> Route · numbers are the pickup order · colours match the car list</>}</div>
          </section>

          {isAdmin && <aside className="map-vehicle-list">
            <div className="map-list-head"><div><span className="eyebrow">ON THIS OUTING</span><h2>Cars</h2></div><span className="vehicle-count">{rows.length}</span></div>
            {shownRows.length ? shownRows.map((row) => <div key={row.outing_vehicle} role="button" tabIndex={0}
              className={`map-vehicle-row map-vehicle-pick${focusCar === row.outing_vehicle ? " is-focused" : ""}${faded(row.outing_vehicle) ? " is-faded" : ""}`}
              style={{ "--car": colorOf.get(row.outing_vehicle) }} title={focusCar === row.outing_vehicle ? "Tap again to show all cars" : "Show this car on the map"}
              onClick={() => setFocusCar((current) => (current === row.outing_vehicle ? null : row.outing_vehicle))}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setFocusCar((current) => (current === row.outing_vehicle ? null : row.outing_vehicle)); } }}>
              <span className={`vehicle-list-icon vehicle-list-colour ${row.status === "active" && !paused(row) ? "vehicle-icon-active" : ""}`}>🚐</span>
              <div className="vehicle-row-info"><strong>{row.vehicle}</strong><span>{row.driver}</span><small>{row.outing_name}</small>
                <small>{row.status === "active" ? (!row.location ? "Location on · waiting for GPS" : paused(row) ? `Signal lost · last update ${formatTimestamp(row.location.recorded_at)}` : `Live · updated ${formatTimestamp(row.location.recorded_at)}`) : row.location ? `Location off · last seen ${formatTimestamp(row.location.recorded_at)}` : "Location off"}</small></div>
              <span className={`vehicle-dot vehicle-dot-${row.status === "active" ? (paused(row) ? "paused" : "active") : "not_started"}`} title={row.status === "active" ? (paused(row) ? "Signal lost" : "Location on") : "Location off"} />
            </div>) : <div className="vehicle-list-empty">{loading ? "Loading assigned cars…" : "No cars are assigned to your outing yet."}</div>}
            <div className="map-browser-note">Captains may need to keep their screen awake. Mobile browsers can pause GPS while running in the background.</div>
          </aside>}
        </div>
        {isAdmin && <div className="dashboard-foot"><span>OUTINGMATE</span><span>Map tiles © OpenStreetMap contributors</span></div>}
      </section>
    </main>
  );
}

