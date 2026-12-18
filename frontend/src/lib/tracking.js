import { useEffect, useState } from "react";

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
