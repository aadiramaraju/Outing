import { useEffect, useRef, useState } from "react";
import { apiRequest } from "../api/client.js";
import { toPoint } from "./tracking.js";

// Best pickup order from the free OSRM demo "trip" service: starts at the driver, visits every
// waiting passenger with a map pin, and ends at whichever pickup makes the total drive shortest.
const TRIP_SERVICE = "https://router.project-osrm.org/trip/v1/driving";
const TRAFFIC_FACTOR = 1.35; // OSRM has no traffic data
const STOP_MINUTES = 2; // time spent at each earlier pickup
const MIN_INTERVAL_MS = 45000; // re-plan at most this often while the car moves
const MAX_MAP_WAYPOINTS = 9;
const REFRESH_MS = 120000; // re-plan even when the car stands still, so passengers' times stay current // Google Maps directions links accept up to 9 stops in between

// ~500 m steps, so the plan is not redone for every GPS update.
const roughly = (value) => (Math.round(value * 200) / 200).toFixed(3);

async function fetchTrip(origin, stops) {
  const coordinates = [origin, ...stops.map((stop) => stop.point)].map(([lat, lng]) => `${lng},${lat}`).join(";");
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${TRIP_SERVICE}/${coordinates}?source=first&roundtrip=false&destination=any&overview=false`, { signal: controller.signal });
    const data = await response.json();
    if (!response.ok || data.code !== "Ok") throw new Error(data.message || "Route planning failed.");
    return data;
  } finally {
    window.clearTimeout(timer);
  }
}

// Turns the OSRM answer into one entry per pickup: order (1 = next), leg and total distance, ETA.
function toPlan(data, stops) {
  const legs = data.trips[0].legs;
  const visits = stops.map((stop, index) => ({ ...stop, position: data.waypoints[index + 1].waypoint_index }))
    .sort((a, b) => a.position - b.position);
  let km = 0;
  let minutes = 0;
  return visits.map((stop, index) => {
    const leg = legs[stop.position - 1];
    km += leg.distance / 1000;
    minutes += (leg.duration / 60) * TRAFFIC_FACTOR + (index > 0 ? STOP_MINUTES : 0);
    return { pickupId: stop.pickupId, point: stop.point, order: index + 1, legKm: leg.distance / 1000, totalKm: km, etaMinutes: minutes };
  });
}

export function fullRouteUrl(origin, plan) {
  if (!plan?.length) return null;
  const stops = plan.slice(0, MAX_MAP_WAYPOINTS + 1).map((stop) => `${stop.point[0]},${stop.point[1]}`);
  const destination = stops.pop();
  const params = new URLSearchParams({ api: "1", destination, travelmode: "driving" });
  if (origin) params.set("origin", `${origin[0]},${origin[1]}`);
  if (stops.length) params.set("waypoints", stops.join("|"));
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/**
 * Suggested pickup order for the car the driver is sharing from. Re-plans when the set of waiting,
 * pinned passengers changes, or when the car has moved ~500 m (at most every 45 s), and shares the
 * plan with the server so passengers see "N pickups before you" and a matching arrival time.
 * Returns { plan: [...], byPickup: Map, origin } or null.
 */
export function usePickupRoute(trip, driverPoint) {
  const [result, setResult] = useState(null);
  const [retry, setRetry] = useState(0);
  const last = useRef({ stopsKey: "", key: "", at: 0 });

  const stops = (trip?.passengers || [])
    .filter((passenger) => passenger.pickup_status === "waiting")
    .map((passenger) => ({ pickupId: passenger.pickup_id, point: toPoint(passenger.pickup_latitude, passenger.pickup_longitude) }))
    .filter((stop) => stop.point);
  const stopsKey = trip ? `${trip.outing_vehicle_id}:${stops.map((stop) => `${stop.pickupId}@${stop.point.join(",")}`).join("|")}` : "";
  const key = trip && driverPoint ? `${stopsKey}#${roughly(driverPoint[0])},${roughly(driverPoint[1])}` : "";

  // Gentle heartbeat: lets the effect below refresh a plan that has not changed for a while.
  useEffect(() => {
    if (!key) return undefined;
    const timer = window.setInterval(() => setRetry((value) => value + 1), 60000);
    return () => window.clearInterval(timer);
  }, [Boolean(key)]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!key) return undefined;
    if (key === last.current.key && Date.now() - last.current.at < REFRESH_MS) return undefined;
    const stopsChanged = stopsKey !== last.current.stopsKey;
    const wait = MIN_INTERVAL_MS - (Date.now() - last.current.at);
    if (!stopsChanged && wait > 0) {
      const again = window.setTimeout(() => setRetry((value) => value + 1), wait);
      return () => window.clearTimeout(again);
    }
    last.current = { stopsKey, key, at: Date.now() };
    const tripId = trip.outing_vehicle_id;
    const origin = driverPoint;
    let cancelled = false;

    const share = (plan) => apiRequest("/tracking/route/", {
      method: "POST",
      body: JSON.stringify({
        outing_vehicle: tripId,
        stops: plan.map((stop) => ({ pickup_id: stop.pickupId, order: stop.order, eta_minutes: Number(stop.etaMinutes.toFixed(1)), distance_km: Number(stop.totalKm.toFixed(2)) })),
      }),
    }).catch(() => {});

    if (!stops.length) {
      setResult({ tripId, plan: [], byPickup: new Map(), origin });
      share([]);
      return undefined;
    }
    fetchTrip(origin, stops)
      .then((data) => {
        if (cancelled) return;
        const plan = toPlan(data, stops);
        setResult({ tripId, plan, byPickup: new Map(plan.map((stop) => [stop.pickupId, stop])), origin });
        share(plan);
      })
      .catch(() => {
        // Keep the last good plan; the next movement or pickup change tries again.
        if (!cancelled) {
          last.current = { ...last.current, key: "" };
          window.setTimeout(() => setRetry((value) => value + 1), 30000);
        }
      });
    return () => { cancelled = true; };
  }, [key, retry]); // eslint-disable-line react-hooks/exhaustive-deps

  return result && trip && result.tripId === trip.outing_vehicle_id ? result : null;
}
