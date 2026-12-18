import { useEffect, useRef, useState } from "react";

// The driver's phone sends a location every 8 seconds. If nothing arrives for this long while
// location is "on", the phone has gone quiet (screen off, no signal, battery) and the car is paused.
export const STALE_AFTER_MS = 45000;

// Average door-to-door city speed used for the rough arrival estimate, and how much longer
// roads are than a straight line.
const CITY_SPEED_KMH = 22;
const ROAD_FACTOR = 1.3;

// Re-renders the caller every `intervalMs` so time-based labels ("paused", ETA) stay current.
export function useNow(intervalMs = 5000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

// When the last location was received. A live update carries the time it arrived on this device
// (`receivedAt`), which does not depend on the driver's phone clock; otherwise use the GPS time.
export function lastUpdateMs(location, receivedAt) {
  if (receivedAt) return receivedAt;
  const recorded = location?.recorded_at ? Date.parse(location.recorded_at) : NaN;
  return Number.isNaN(recorded) ? null : recorded;
}

// Location is switched on but no update has arrived recently.
export function isPaused(status, location, receivedAt, now) {
  if (status !== "active") return false;
  const last = lastUpdateMs(location, receivedAt);
  return last === null || now - last > STALE_AFTER_MS;
}

export function toPoint(latitude, longitude) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (latitude === null || latitude === undefined || longitude === null || longitude === undefined) return null;
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
}

export function distanceKm([lat1, lng1], [lat2, lng2]) {
  const rad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Road distance and drive time from the free OSRM demo router (no traffic data, so time is padded).
const ROUTER = "https://router.project-osrm.org/route/v1/driving";
const TRAFFIC_FACTOR = 1.35;
const MIN_ROUTE_INTERVAL_MS = 20000;

function formatDistance(km) {
  if (km < 1) return `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m`;
  return km >= 10 ? `${Math.round(km)} km` : `${km.toFixed(1).replace(/\.0$/, "")} km`;
}

// Time as an honest range (about ±15%) that narrows as the car gets closer:
// "30–40 min" far away, "12–16 min" mid-way, "5–8 min" close, then "a few minutes" and "now".
export function timeRange(minutes) {
  let low = Math.max(1, Math.floor(minutes * 0.85));
  let high = Math.ceil(minutes * 1.15);
  if (high - low < 2) high = low + 2;
  if (high > 30) {
    // Far away: clean steps of 5 minutes.
    low = Math.round((minutes * 0.85) / 5) * 5;
    high = Math.round((minutes * 1.15) / 5) * 5;
    if (high <= low) high = low + 5;
  }
  return `${low}–${high} min`;
}

function describe(km, minutes, byRoad) {
  const distance = formatDistance(km);
  if (km < 0.15) return { text: "Your car is arriving now", distance, minutes: 0, byRoad };
  if (km < 1) return { text: "Your car is arriving in a few minutes", distance, minutes, byRoad };
  return { text: `Your car is ${timeRange(minutes)} away`, distance, minutes, byRoad };
}

// Estimate shared by the driver's planned route (includes the pickups before mine).
// Fresh for 4 minutes; the time counts down from when it was planned.
export const ROUTE_FRESH_MS = 240000;
export function routeEstimate(route, now = Date.now()) {
  if (!route || route.etaMinutes == null || !route.updatedAt) return null;
  const age = now - Date.parse(route.updatedAt);
  if (Number.isNaN(age) || age > ROUTE_FRESH_MS) return null;
  const minutes = Math.max(0, route.etaMinutes - age / 60000);
  const estimate = describe(route.distanceKm ?? 0, minutes, true);
  if (route.stopsBefore > 0 && estimate.text.startsWith("Your car is")) {
    estimate.text = `Your car is ${timeRange(Math.max(minutes, 1))} away`;
  }
  estimate.stopsBefore = route.stopsBefore;
  return estimate;
}

// Arrival estimate by road, refreshed as the car moves (at most every 20 s); falls back to a
// straight-line estimate scaled for roads when the router can't be reached.
export function useArrivalEstimate(carPoint, pickupPoint) {
  const [road, setRoad] = useState(null);
  const [retry, setRetry] = useState(0);
  const last = useRef({ key: "", at: 0 });
  // ~100 m steps, so small GPS jitter does not trigger new requests.
  const key = carPoint && pickupPoint
    ? `${carPoint[0].toFixed(3)},${carPoint[1].toFixed(3)}>${pickupPoint[0].toFixed(5)},${pickupPoint[1].toFixed(5)}` : "";

  useEffect(() => {
    if (!key) { setRoad(null); return undefined; }
    const pickupChanged = !last.current.key.endsWith(key.slice(key.indexOf(">")));
    if (key === last.current.key) return undefined;
    const wait = MIN_ROUTE_INTERVAL_MS - (Date.now() - last.current.at);
    if (!pickupChanged && wait > 0) {
      // Too soon after the last request: ask again once the interval has passed.
      const again = window.setTimeout(() => setRetry((value) => value + 1), wait);
      return () => window.clearTimeout(again);
    }
    last.current = { key, at: Date.now() };
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    fetch(`${ROUTER}/${carPoint[1]},${carPoint[0]};${pickupPoint[1]},${pickupPoint[0]}?overview=false`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        const route = data?.routes?.[0];
        setRoad(route ? { key, km: route.distance / 1000, minutes: (route.duration / 60) * TRAFFIC_FACTOR } : null);
      })
      .catch(() => { if (!controller.signal.aborted) setRoad(null); })
      .finally(() => window.clearTimeout(timer));
    return () => { window.clearTimeout(timer); };
  }, [key, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!carPoint || !pickupPoint) return null;
  if (road) return describe(road.km, road.minutes, true);
  const km = distanceKm(carPoint, pickupPoint) * ROAD_FACTOR;
  return describe(km, (km / CITY_SPEED_KMH) * 60, false);
}

// Rough arrival estimate from the car to a pickup point, e.g. { text: "About 8 min away", distance: "3.2 km" }.
export function arrivalEstimate(carPoint, pickupPoint) {
  if (!carPoint || !pickupPoint) return null;
  const km = distanceKm(carPoint, pickupPoint);
  const distance = km < 1 ? `${Math.max(50, Math.round((km * 1000) / 50) * 50)} m` : `${km.toFixed(1)} km`;
  if (km < 0.15) return { text: "Your car is arriving now", distance, minutes: 0 };
  const minutes = Math.max(1, Math.round(((km * ROAD_FACTOR) / CITY_SPEED_KMH) * 60));
  return { text: `Your car is about ${minutes} min away`, distance, minutes };
}

// Google Maps directions to a pickup: exact pin when we have one, otherwise the typed address.
export function directionsUrl(latitude, longitude, address) {
  const point = toPoint(latitude, longitude);
  const destination = point ? `${point[0]},${point[1]}` : (address || "").trim();
  if (!destination) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving`;
}

export function clockTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
