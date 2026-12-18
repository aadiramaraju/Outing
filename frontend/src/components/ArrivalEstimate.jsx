import { useArrivalEstimate } from "../lib/tracking.js";

// "🚐 Your car is about 18 min away · 13.2 km by road". Renders nothing without both points.
export default function ArrivalEstimate({ carPoint, pickupPoint, variant = "card" }) {
  const eta = useArrivalEstimate(carPoint, pickupPoint);
  if (!eta) return null;
  const detail = `${eta.distance} ${eta.byRoad ? "by road" : "away"} · estimate`;
  if (variant === "map") return <div className="map-eta-chip" role="status"><strong>{eta.text}</strong><span>{detail}</span></div>;
  return <div className="employee-eta" role="status"><span aria-hidden="true">🚐</span><div><strong>{eta.text}</strong><small>{detail}</small></div></div>;
}
