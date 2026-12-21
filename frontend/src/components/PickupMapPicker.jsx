import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapContainer, Marker, TileLayer, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "../pickup-picker.css";
import { plusCodeToPoint } from "../lib/pluscode.js";

// Free OpenStreetMap place search, only on the admin's own actions (search, tap).
// Photon is tried first (works from any network); Nominatim is the backup.
const PHOTON = "https://photon.komoot.io";
const NOMINATIM = "https://nominatim.openstreetmap.org";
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

async function getJson(url, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    window.clearTimeout(timer);
  }
}

// "Name, street, area, city" from a Photon result.
function photonLabel(properties = {}) {
  const street = [properties.housenumber, properties.street].filter(Boolean).join(" ");
  const parts = [properties.name, street, properties.locality || properties.district, properties.city || properties.county, properties.state];
  return [...new Set(parts.filter(Boolean))].slice(0, 4).join(", ");
}
const shortName = (displayName = "") => displayName.split(",").slice(0, 4).join(",").trim();

// Coordinates or a Google Maps link pasted into the search box, e.g. "17.4435, 78.3772",
// ".../@17.4435,78.3772,17z", "...?q=17.4435,78.3772" or "...!3d17.4435!4d78.3772".
function pastedPoint(text) {
  const patterns = [/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/,
    /[?&](?:q|ll|query|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i, /^\s*(-?\d{1,2}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)\s*$/];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const lat = Number(match[1]);
      const lng = Number(match[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return [lat, lng];
    }
  }
  return null;
}
const isShortMapsLink = (text) => /(maps\.app\.goo\.gl|goo\.gl\/maps)/i.test(text);

// The map is already centred on the city, so "mindspace hyderabad" searches better as "mindspace".
function withoutCity(text) {
  const trimmed = text.replace(/\b(hyderabad|secunderabad|telangana|india)\b/gi, " ").replace(/[\s,]+/g, " ").trim();
  // Keep the name when it is the place itself: "Secunderabad Railway Station" is not just "Railway Station".
  return withoutExtraWords(trimmed) ? trimmed : text;
}

// How people type well-known Hyderabad names vs how the free map spells them.
const SPELLINGS = [
  [/\bhi[\s-]?tech?\b/gi, "hitec"],
  [/\bnex[aeu]s+\b|\bnexsus\b/gi, "nexus"],
  [/\bsarath\b/gi, "sarat"],
  [/\bamb(\s+(mall|cinemas?))?\b/gi, "amb cinemas"],
  [/\b(sujana\s*forum|forum\s*sujana)(\s*mall)?\b/gi, "forum mall"],
  [/\bcyber\s*tower\b/gi, "cyber towers"],
  [/\bin\s*orbit\b/gi, "inorbit"],
  [/\bshilpa\s*ramam\b/gi, "shilparamam"],
  [/\bmind\s*space\b/gi, "mindspace"],
];
function fixSpelling(text) {
  return SPELLINGS.reduce((result, [pattern, fixed]) => result.replace(pattern, fixed), text);
}

// Words people add that the free map doesn't use in names: "raidurg metro" is mapped as "Raidurg".
const EXTRA_WORDS = /\b(metro|station|stn|railway|bus\s*stop|stop|near|opp|opposite|beside|behind|back\s*side|gate|signal|junction)\b/gi;
function withoutExtraWords(text) {
  return text.replace(EXTRA_WORDS, " ").replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "").trim();
}
const STATION_KINDS = new Set(["station", "train_station", "stop", "halt", "subway_entrance", "platform", "stop_position"]);
let photonSlowUntil = 0;
const MAX_KM = 300; // pickups are around the office, not in another state

function kmBetween([lat1, lng1], [lat2, lng2]) {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// Returns [{ id, label, point: [lat, lng], kind }], nearby places only, stations first when asked for one.
async function searchPlaces(rawText, near, wantsStation = false) {
  const text = withoutCity(rawText);
  const fromPhoton = async (timeoutMs) => {
    const data = await getJson(`${PHOTON}/api/?limit=15&lang=en&q=${encodeURIComponent(text)}&lat=${near[0]}&lon=${near[1]}`, timeoutMs);
    return (data.features || []).filter((feature) => !feature.properties?.countrycode || feature.properties.countrycode === "IN")
      .map((feature, index) => ({ id: `p${index}-${feature.properties?.osm_id}`, label: photonLabel(feature.properties), point: [feature.geometry.coordinates[1], feature.geometry.coordinates[0]], kind: feature.properties?.osm_value, road: feature.properties?.osm_key === "highway" && !STATION_KINDS.has(feature.properties?.osm_value) }));
  };
  // Backup, limited to about 65 km around the map so "Inorbit Mall" is the Hyderabad one, not Mumbai's.
  const fromNominatim = async () => {
    const box = [near[1] - 0.6, near[0] + 0.6, near[1] + 0.6, near[0] - 0.6].join(",");
    const data = await getJson(`${NOMINATIM}/search?format=jsonv2&limit=8&countrycodes=in&viewbox=${box}&bounded=1&q=${encodeURIComponent(text)}`);
    return data.map((result) => ({ id: `n${result.place_id}`, label: shortName(result.display_name), point: [Number(result.lat), Number(result.lon)], kind: result.type, road: result.category === "highway" && !STATION_KINDS.has(result.type) }));
  };
  // Photon is sometimes slow: give it 7 s, then the backup, then Photon once more with longer to answer.
  // After a slow answer, use the backup first for a minute so each retry doesn't wait again.
  let found;
  try {
    if (Date.now() < photonSlowUntil) throw new Error("Photon was slow just now");
    found = await fromPhoton(7000);
  } catch {
    photonSlowUntil = Math.max(photonSlowUntil, Date.now() + 60000);
    try { found = await fromNominatim(); }
    catch { found = await fromPhoton(15000); }
  }
  const nearby = found.filter((result) => kmBetween(result.point, near) <= MAX_KM);
  // "Inorbit Mall" should list the mall before "Inorbit Mall Road"; stations first when one was asked for.
  const rank = (result) => (wantsStation && STATION_KINDS.has(result.kind) ? 0 : result.road ? 2 : 1);
  nearby.sort((a, b) => rank(a) - rank(b));
  return nearby.slice(0, 6);
}

export async function addressAt([lat, lng]) {
  try {
    const data = await getJson(`${PHOTON}/reverse?lang=en&lat=${lat}&lon=${lng}`);
    const label = photonLabel(data.features?.[0]?.properties);
    if (label) return label;
  } catch { /* try the backup */ }
  const data = await getJson(`${NOMINATIM}/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`);
  return shortName(data?.display_name);
}

/**
 * Modal to choose a pickup spot: search a place or tap the map, adjust the address, then confirm.
 * onPick receives { latitude, longitude, address } or null to remove the pin.
 */
export default function PickupMapPicker({ initial, title = "Pick the pickup point", pinHint = "Tap the map to drop the pickup pin",
  addressLabel = "Address shown to the employee and captain", addressPlaceholder = "Gate, building, landmark", onPick, onClose }) {
  const start = initial?.latitude != null && initial?.longitude != null ? [Number(initial.latitude), Number(initial.longitude)] : null;
  const [point, setPoint] = useState(start);
  const [center, setCenter] = useState(start || FALLBACK_CENTER);
  const [address, setAddress] = useState(initial?.address || "");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [notFound, setNotFound] = useState("");
  // A new pin brings its own place name, replacing the old address, unless the admin types one here.
  const addressTouched = useRef(false);
  const latestPoint = useRef(null);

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
    latestPoint.current = next;
    setResults([]);
    setMessage("");
    setNotFound("");
    if (label) {
      if (!addressTouched.current) setAddress(label);
      return;
    }
    try {
      const label = await addressAt(next);
      // Ignore a slow answer for a pin that has since moved.
      if (label && !addressTouched.current && latestPoint.current === next) setAddress(label);
    } catch {
      // The pin is what matters; the address can be typed.
    }
  }

  // No <form> here: the picker opens inside the Assignments form, and a nested submit would save/reload that page.
  async function search() {
    const text = query.trim();
    if (!text) return;
    const pasted = pastedPoint(text);
    const plusCode = pasted ? null : plusCodeToPoint(text, point || center);
    if (pasted || plusCode) {
      const target = pasted || plusCode;
      setCenter(target);
      place(target);
      setMessage(pasted ? "Pin placed from the coordinates you pasted." : "Pin placed from the Google Plus Code you pasted.");
      return;
    }
    if (isShortMapsLink(text)) {
      setMessage("Short Google Maps links can't be read here. In Google Maps, long-press (or right-click) the place, copy the numbers like 17.4435, 78.3772, and paste them here.");
      return;
    }
    setBusy(true);
    setMessage("");
    setNotFound("");
    try {
      // Long addresses pasted from elsewhere often fail as a whole: retry with the first parts only.
      const fixed = fixSpelling(text);
      const parts = fixed.split(",").map((part) => part.trim()).filter(Boolean);
      // Then without words like "metro" or "near" that the free map leaves out of names.
      const firstTry = [fixed, parts.slice(0, 2).join(", "), parts[0], text];
      const attempts = [...new Set([...firstTry, ...firstTry.map(withoutExtraWords)].filter(Boolean))];
      const wantsStation = /\b(metro|station|stn|railway|bus\s*stop|stop)\b/i.test(text);
      let data = [];
      for (const attempt of attempts) {
        const found = await searchPlaces(attempt, point || center, wantsStation);
        if (!data.length) data = found;
        // Asked for a station but only got e.g. "Station Road": keep trying, then put stations on top.
        if (wantsStation && !found.some((result) => STATION_KINDS.has(result.kind))) continue;
        if (found.length) { data = wantsStation ? [...found, ...data.filter((old) => !found.some((result) => result.id === old.id))].slice(0, 6) : found; break; }
      }
      setResults(data);
      setNotFound(data.length ? "" : text);
    } catch {
      setMessage("Place search isn't available right now. You can still tap the map to drop the pin.");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!point) return;
    let label = address.trim();
    if (!label) {
      // The place-name lookup hadn't finished (or failed): look it up now, else use the coordinates.
      setBusy(true);
      try { label = (await addressAt(point)) || ""; } catch { /* use the coordinates */ }
      setBusy(false);
      if (!label) label = `${round6(point[0])}, ${round6(point[1])}`;
    }
    onPick({ latitude: round6(point[0]), longitude: round6(point[1]), address: label });
  }

  // Rendered on <body> so it sits above everything and outside the page's own form.
  return createPortal(<div className="picker-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="picker-dialog" role="dialog" aria-modal="true" aria-label={title}>
      <header className="picker-head"><div><strong>{title}</strong><small>Search a place or tap the map. Drag the pin to adjust.</small></div>
        <button type="button" className="picker-close" onClick={onClose} aria-label="Close">×</button></header>

      <div className="picker-search">
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a place, or paste Google Maps coordinates / link" autoFocus
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); search(); } }} />
        <button type="button" onClick={search} disabled={busy || !query.trim()}>{busy ? "Searching…" : "Search"}</button>
      </div>
      {results.length > 0 && <ul className="picker-results">{results.map((result) => <li key={result.id}>
        <button type="button" onClick={() => { setCenter(result.point); place(result.point, result.label); }}>{result.label}</button></li>)}</ul>}
      {message && <p className="picker-message">{message}</p>}
      {notFound && <p className="picker-message">
        Not on the free map. <a href={`https://www.google.com/maps/search/${encodeURIComponent(`${notFound}, Hyderabad`)}`} target="_blank" rel="noreferrer">Search “{notFound}” in Google Maps</a>, copy its Plus Code or numbers (like 17.4435, 78.3772) and paste them here. Or tap the map.
      </p>}

      <div className="picker-map">
        <MapContainer center={center} zoom={start ? 16 : 13} scrollWheelZoom className="picker-leaflet">
          <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19} />
          <ClickToPlace onPlace={(next) => place(next)} />
          <FlyTo point={point || center} />
          {point && <Marker position={point} icon={pinIcon} draggable eventHandlers={{ dragend: (event) => { const ll = event.target.getLatLng(); place([ll.lat, ll.lng]); } }} />}
        </MapContainer>
        {!point && <div className="picker-hint">{pinHint}</div>}
      </div>

      <label className="picker-address"><span>{addressLabel}</span>
        <input value={address} onChange={(event) => { addressTouched.current = true; setAddress(event.target.value); }} placeholder={addressPlaceholder}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); } }} /></label>

      <footer className="picker-foot">
        {start && <button type="button" className="picker-remove" onClick={() => onPick(null)}>Remove pin</button>}
        <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
        <button type="button" className="admin-primary-link" onClick={confirm} disabled={!point || busy}>{busy ? "Finding address…" : "Use this point"}</button>
      </footer>
    </div>
  </div>, document.body);
}
