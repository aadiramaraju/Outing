import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapContainer, Marker, Polyline, TileLayer, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { directionsUrl } from "../lib/tracking.js";

/*
 * Turn-by-turn navigation inside the app, so the captain's live location keeps being shared
 * (it stops when the captain switches to another app such as Google Maps).
 * Road routes and turn instructions come from the free OSRM service.
 */
const ROUTE_SERVICE = "https://router.project-osrm.org/route/v1/driving";
const ARRIVED_M = 45; // this close to the stop counts as arrived
const OFF_ROUTE_M = 70; // further than this from the route line: plan a new route
const REROUTE_GAP_MS = 12000;

const toRad = (deg) => (deg * Math.PI) / 180;
function metersBetween([lat1, lng1], [lat2, lng2]) {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
// Distance from a point to the route line (flat-earth approximation is fine at city scale).
function metersFromLine(point, line) {
  if (!line.length) return Infinity;
  const k = Math.cos(toRad(point[0]));
  const xy = ([lat, lng]) => [lng * k * 111320, lat * 110540];
  const [px, py] = xy(point);
  let best = Infinity;
  for (let i = 1; i < line.length; i += 1) {
    const [ax, ay] = xy(line[i - 1]);
    const [bx, by] = xy(line[i]);
    const dx = bx - ax;
    const dy = by - ay;
    const t = dx || dy ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))) : 0;
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}
const distanceLabel = (meters) => (meters >= 1000 ? `${(meters / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(meters / 10) * 10)} m`);
const minutesLabel = (seconds) => { const minutes = Math.max(1, Math.round(seconds / 60)); return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`; };

// OSRM maneuver -> short instruction and arrow.
function instructionOf(step) {
  if (!step) return { text: "", arrow: "↑" };
  const { type, modifier = "", exit } = step.maneuver;
  const road = step.name ? ` onto ${step.name}` : "";
  const turn = { left: "Turn left", right: "Turn right", "slight left": "Keep slightly left", "slight right": "Keep slightly right", "sharp left": "Turn sharp left", "sharp right": "Turn sharp right", uturn: "Make a U-turn", straight: "Go straight" }[modifier] || "Continue";
  const arrow = modifier.includes("left") ? (modifier.includes("slight") ? "↖" : "↰") : modifier.includes("right") ? (modifier.includes("slight") ? "↗" : "↱") : modifier === "uturn" ? "↶" : "↑";
  if (type === "depart") return { text: `Head out${road}`, arrow: "↑" };
  if (type === "arrive") return { text: "You will arrive at the stop", arrow: "◎" };
  if (type === "roundabout" || type === "rotary") return { text: `At the roundabout take exit ${exit || ""}${road}`.replace("  ", " "), arrow: "⟳" };
  if (type === "merge") return { text: `Merge${road}`, arrow };
  if (type === "on ramp") return { text: `Take the ramp${road}`, arrow };
  if (type === "off ramp") return { text: `Take the exit${road}`, arrow };
  if (type === "fork") return { text: `${modifier.includes("left") ? "Keep left" : modifier.includes("right") ? "Keep right" : "Continue"} at the fork${road}`, arrow };
  if (type === "end of road") return { text: `At the end of the road ${turn.toLowerCase()}${road}`, arrow };
  if (type === "continue" || type === "new name") return { text: `Continue${road}`, arrow: "↑" };
  return { text: `${turn}${road}`, arrow };
}

const carIcon = L.divIcon({ className: "nav-car-icon", html: "<span>🚐</span>", iconSize: [36, 36], iconAnchor: [18, 18] });
const stopIcon = L.divIcon({ className: "nav-stop-icon", html: "<span>📍</span>", iconSize: [34, 34], iconAnchor: [17, 32] });

function FollowCar({ point, follow }) {
  const map = useMap();
  useEffect(() => { if (point && follow) map.setView(point, Math.max(map.getZoom(), 16), { animate: true }); }, [point, follow, map]);
  return null;
}
function StopFollowOnDrag({ onDrag }) {
  const map = useMap();
  useEffect(() => { map.on("dragstart", onDrag); return () => { map.off("dragstart", onDrag); }; }, [map, onDrag]);
  return null;
}

/**
 * stops: [{ id, name, address, point:[lat,lng], kind: "pickup"|"destination", passenger? }] in driving order.
 * startId: the stop to begin with. onWaiting / onPickedUp(stop): update the pickup. live: location is being shared.
 */
export default function InAppNavigation({ stops, startId, live, onWaiting, onPickedUp, onClose }) {
  const [currentId, setCurrentId] = useState(startId);
  const stop = stops.find((item) => item.id === currentId) || stops[0] || null;
  const [position, setPosition] = useState(null);
  const [gpsError, setGpsError] = useState("");
  const [route, setRoute] = useState(null); // { line, steps, distance, duration }
  const [routeError, setRouteError] = useState("");
  const [stepIndex, setStepIndex] = useState(1);
  const [follow, setFollow] = useState(true);
  const [voice, setVoice] = useState(true);
  const lastRouteAt = useRef(0);
  const spoken = useRef("");

  // Own GPS watch for a smooth display (sharing to riders continues on the captain page underneath).
  useEffect(() => {
    if (!navigator.geolocation) { setGpsError("This browser cannot read GPS."); return undefined; }
    const id = navigator.geolocation.watchPosition(
      (next) => { setPosition([next.coords.latitude, next.coords.longitude]); setGpsError(""); },
      () => setGpsError("Waiting for GPS… keep location turned on."),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);

  // Keep the screen on while navigating, so the phone doesn't lock and location keeps flowing.
  useEffect(() => {
    let lock = null;
    let alive = true;
    const ask = async () => { try { if (alive && document.visibilityState === "visible" && navigator.wakeLock) lock = await navigator.wakeLock.request("screen"); } catch { /* not supported */ } };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => { alive = false; document.removeEventListener("visibilitychange", ask); lock?.release?.().catch(() => {}); };
  }, []);

  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  const say = useCallback((text) => {
    if (!voice || !text || !window.speechSynthesis || spoken.current === text) return;
    spoken.current = text;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { lang: "en-IN", rate: 1 }));
  }, [voice]);

  const planRoute = useCallback(async (from, to) => {
    lastRouteAt.current = Date.now();
    try {
      const response = await fetch(`${ROUTE_SERVICE}/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&steps=true`);
      const data = await response.json();
      const best = data.routes?.[0];
      if (!best) throw new Error("no route");
      setRoute({
        line: best.geometry.coordinates.map(([lng, lat]) => [lat, lng]),
        steps: best.legs[0].steps,
        distance: best.distance,
        duration: best.duration,
      });
      setStepIndex(1);
      setRouteError("");
    } catch {
      setRouteError("Route could not be loaded. Retrying…");
    }
  }, []);

  // New stop: plan from where the car is.
  useEffect(() => { setRoute(null); spoken.current = ""; if (position && stop) planRoute(position, stop.point); }, [stop?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // First fix, off the route, or a failed route: plan again (not too often).
  useEffect(() => {
    if (!position || !stop) return;
    const tooSoon = Date.now() - lastRouteAt.current < REROUTE_GAP_MS;
    if (!route && !tooSoon) planRoute(position, stop.point);
    else if (route && !tooSoon && metersFromLine(position, route.line) > OFF_ROUTE_M) planRoute(position, stop.point);
  }, [position]); // eslint-disable-line react-hooks/exhaustive-deps

  const toStop = position && stop ? metersBetween(position, stop.point) : null;
  const arrived = toStop != null && toStop <= ARRIVED_M;

  // Move to the next instruction once its turn is passed.
  const step = route?.steps?.[stepIndex];
  const toTurn = position && step ? metersBetween(position, [step.maneuver.location[1], step.maneuver.location[0]]) : null;
  useEffect(() => {
    if (route && toTurn != null && toTurn < 20 && stepIndex < route.steps.length - 1) setStepIndex((index) => index + 1);
  }, [toTurn, route, stepIndex]);
  const instruction = instructionOf(step);
  useEffect(() => {
    if (arrived) say(`You have arrived at ${stop?.name}'s pickup point`);
    else if (instruction.text && toTurn != null && toTurn < 250) say(`In ${distanceLabel(toTurn)}, ${instruction.text}`);
  }, [arrived, instruction.text, toTurn != null && toTurn < 250]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remaining distance/time: the route's own figures, scaled by how much of it is left.
  const left = useMemo(() => {
    if (!route || toStop == null) return null;
    const share = Math.min(1, toStop / Math.max(1, metersBetween(route.line[0], route.line[route.line.length - 1])));
    return { meters: Math.max(toStop, route.distance * share), seconds: route.duration * share };
  }, [route, toStop]);

  const index = stops.findIndex((item) => item.id === stop?.id);
  const next = stops.slice(index + 1).find((item) => item.kind === "destination" || item.passenger?.pickup_status === "waiting");
  const passenger = stop?.passenger;
  const googleUrl = stop ? directionsUrl(stop.point[0], stop.point[1], stop.address) : null;

  if (!stop) return null;
  return createPortal(<div className="nav-screen" role="dialog" aria-label="Navigation">
    <div className="nav-top">
      <div className="nav-arrow" aria-hidden="true">{arrived ? "◎" : instruction.arrow}</div>
      <div className="nav-instruction">
        {arrived ? <><strong>You have arrived</strong><span>{stop.kind === "destination" ? stop.name : `${stop.name}'s pickup point`}</span></>
          : route ? <><strong>{toTurn != null ? distanceLabel(toTurn) : ""}</strong><span>{instruction.text}</span></>
            : <><strong>Planning route…</strong><span>{gpsError || routeError || "Finding the road to the stop"}</span></>}
      </div>
      <button type="button" className="nav-icon-btn" onClick={() => { setVoice((value) => !value); window.speechSynthesis?.cancel(); }} aria-label={voice ? "Mute voice" : "Turn voice on"}>{voice ? "🔊" : "🔇"}</button>
    </div>

    <div className="nav-map">
      <MapContainer center={position || stop.point} zoom={16} zoomControl={false} attributionControl={false} style={{ height: "100%", width: "100%" }}>
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        <FollowCar point={position} follow={follow} />
        <StopFollowOnDrag onDrag={() => setFollow(false)} />
        {route && <Polyline positions={route.line} pathOptions={{ color: "#1a73e8", weight: 7, opacity: 0.85 }} />}
        <Marker position={stop.point} icon={stopIcon} />
        {position && <Marker position={position} icon={carIcon} />}
      </MapContainer>
      {!follow && <button type="button" className="nav-recenter" onClick={() => setFollow(true)}>◎ Re-center</button>}
      <span className={`nav-live${live ? " is-on" : ""}`}><i />{live ? "Live location on" : "Live location off"}</span>
    </div>

    <div className="nav-bottom">
      <div className="nav-stop">
        <div><small>{stop.kind === "destination" ? "DESTINATION" : `PICKUP ${index + 1} OF ${stops.filter((item) => item.kind === "pickup").length}`}</small>
          <strong>{stop.name}</strong><span>{stop.address || "Pinned on map"}</span></div>
        {left && !arrived && <div className="nav-eta"><b>{minutesLabel(left.seconds)}</b><span>{distanceLabel(left.meters)}</span></div>}
      </div>

      {passenger && passenger.pickup_status === "waiting" && passenger.passenger_waiting_since && <p className="nav-them-waiting">⏳ {stop.name.split(" ")[0]} is at the pickup point, waiting for you</p>}

      <div className="nav-actions">
        {passenger && passenger.pickup_status === "waiting" && <>
          <button type="button" className={`nav-btn${passenger.captain_waiting_since ? " is-on" : ""}`} onClick={() => onWaiting(stop)}>{passenger.captain_waiting_since ? "✓ Waiting at pickup" : "I'm here, waiting"}</button>
          <button type="button" className="nav-btn is-primary" onClick={() => { onPickedUp(stop); if (next) setCurrentId(next.id); }}>Picked up{next ? " · next stop" : ""}</button>
        </>}
        {passenger && passenger.pickup_status !== "waiting" && next && <button type="button" className="nav-btn is-primary" onClick={() => setCurrentId(next.id)}>Go to next stop</button>}
        {!passenger && next && <button type="button" className="nav-btn is-primary" onClick={() => setCurrentId(next.id)}>Next stop</button>}
      </div>

      <div className="nav-foot">
        <button type="button" className="nav-exit" onClick={onClose}>✕ Exit navigation</button>
        {googleUrl && <a href={googleUrl} target="_blank" rel="noreferrer" title="Your live location pauses while you are in Google Maps">Open in Google Maps</a>}
      </div>
    </div>
  </div>, document.body);
}
