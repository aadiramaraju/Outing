import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "../pickup-picker.css";

// Free OpenStreetMap place search. Used only on the admin's own actions (search, tap), within its usage policy.
const GEOCODER = "https://nominatim.openstreetmap.org";
const FALLBACK_CENTER = [17.385, 78.4867];
const pinIcon = L.divIcon({ className: "picker-pin", html: "<span>📍</span>", iconSize: [34, 34], iconAnchor: [17, 32] });

function ClickToPlace({ onPlace }) {
  useMapEvents({ click: (event) => onPlace([event.latlng.lat, event.latlng.lng]) });
  return null;
}

function FlyTo({ point }) {
  const map = useMap();
  const key = point ? point.join(",") : "";
  useEffect(() => {
    if (point) map.setView(point, Math.max(map.getZoom(), 16));
  }, [key, map]);
  return null;
}

const round6 = (value) => Math.round(value * 1e6) / 1e6;

async function lookup(path) {
  const response = await fetch(`${GEOCODER}${path}`, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error("Place search is not available right now.");
  return response.json();
}

/**
 * Modal to choose a pickup spot: search a place or tap the map, adjust the address, then confirm.
 * onPick receives { latitude, longitude, address } or null to remove the pin.
 */
export default function PickupMapPicker({ initial, title = "Pick the pickup point", onPick, onClose }) {
  const start = initial?.latitude != null && initial?.longitude != null ? [Number(initial.latitude), Number(initial.longitude)] : null;
  const [point, setPoint] = useState(start);
  const [center, setCenter] = useState(start || FALLBACK_CENTER);
  const [address, setAddress] = useState(initial?.address || "");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const addressTouched = useRef(Boolean(initial?.address));

  // Without a saved pin, start the map where the admin is (if the browser allows it).
  useEffect(() => {
    if (start || !navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition((position) => setCenter([position.coords.latitude, position.coords.longitude]), () => {}, { timeout: 5000 });
  }, []);

  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function place(next, label) {
    setPoint(next);
    setResults([]);
    setMessage("");
    if (label) {
      if (!addressTouched.current) setAddress(label);
      return;
    }
    try {
      const data = await lookup(`/reverse?format=jsonv2&zoom=18&lat=${next[0]}&lon=${next[1]}`);
      if (data?.display_name && !addressTouched.current) setAddress(data.display_name.split(",").slice(0, 4).join(",").trim());
    } catch {
      // The pin is what matters; the address can be typed.
    }
  }

  // No <form> here: the picker opens inside the Assignments form, and a nested submit would save/reload that page.
  async function search() {
    const text = query.trim();
    if (!text) return;
    setBusy(true);
    setMessage("");
    try {
      const data = await lookup(`/search?format=jsonv2&limit=5&countrycodes=in&q=${encodeURIComponent(text)}`);
      setResults(data);
      if (!data.length) setMessage("No places found. Try a nearby landmark, or tap the map.");
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  function confirm() {
    if (!point) return;
    onPick({ latitude: round6(point[0]), longitude: round6(point[1]), address: address.trim() });
  }

  // Rendered on <body> so it sits above everything and outside the page's own form.
  return createPortal(<div className="picker-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="picker-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header className="picker-head"><div><strong>{title}</strong><small>Search a place or tap the map. Drag the pin to adjust.</small></div>
        <button type="button" className="picker-close" onClick={onClose} aria-label="Close">×</button></header>

      <div className="picker-search">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search area, landmark, building…" autoFocus
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); search(); } }} />
        <button type="button" onClick={search} disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
      </div>
      {results.length > 0 && <ul className="picker-results">{results.map((result) => <li key={result.place_id}>
        <button type="button" onClick={() => { const next = [Number(result.lat), Number(result.lon)]; setCenter(next); place(next, result.display_name.split(",").slice(0, 4).join(",").trim()); }}>
          {result.display_name}</button></li>)}</ul>}
      {message && <p className="picker-message">{message}</p>}

      <div className="picker-map">
        <MapContainer center={center} zoom={start ? 16 : 13} scrollWheelZoom className="picker-leaflet">
          <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19} />
          <ClickToPlace onPlace={(next) => place(next)} />
          <FlyTo point={point || center} />
          {point && <Marker position={point} icon={pinIcon} draggable eventHandlers={{ dragend: (event) => { const ll = event.target.getLatLng(); place([ll.lat, ll.lng]); } }} />}
        </MapContainer>
        {!point && <div className="picker-hint">Tap the map to drop the pickup pin</div>}
      </div>

      <label className="picker-address"><span>Address shown to the employee and driver</span>
        <input value={address} onChange={(event) => { addressTouched.current = true; setAddress(event.target.value); }} placeholder="Gate, building, landmark"
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); } }} /></label>

      <footer className="picker-foot">
        {start && <button type="button" className="picker-remove" onClick={() => onPick(null)}>Remove pin</button>}
        <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
        <button type="button" className="admin-primary-link" onClick={confirm} disabled={!point}>Use this point</button>
      </footer>
    </div>
  </div>, document.body);
}
