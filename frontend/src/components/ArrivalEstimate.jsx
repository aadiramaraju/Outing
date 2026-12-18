import { routeEstimate, useArrivalEstimate, useNow } from "../lib/tracking.js";

// "🚐 Your car is 20–28 min away · about 13 km by road · 2 pickups before you".
// Uses the driver's planned route when it is fresh (it includes earlier pickups), otherwise a
// direct road estimate from the car to this pickup.
export default function ArrivalEstimate({ carPoint, pickupPoint, route, variant = "card" }) {
  const now = useNow(15000);
  const planned = routeEstimate(route, now);
  const direct = useArrivalEstimate(planned ? null : carPoint, planned ? null : pickupPoint);
  const eta = planned || direct;
  if (!eta) return null;
  const queue = planned ? (planned.stopsBefore > 0 ? `${planned.stopsBefore} pickup${planned.stopsBefore === 1 ? "" : "s"} before you` : "You're next") : "";
  const detail = [`about ${eta.distance}${eta.byRoad ? " by road" : ""}`, queue].filter(Boolean).join(" · ");
  if (variant === "map") return <div className="map-eta-chip" role="status"><strong>{eta.text}</strong><span>{detail}</span></div>;
  return <div className="employee-eta" role="status"><span aria-hidden="true">🚐</span><div><strong>{eta.text}</strong><small>{detail}</small></div></div>;
}
