import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate } from "react-router";
import { apiRequest, getStoredSession, pauseTripOnPageClose } from "../api/client.js";
import { useAuth } from "../auth/AuthContext.jsx";
import { directionsUrl, timeRange, toPoint } from "../lib/tracking.js";
import { fullRouteUrl, usePickupRoute } from "../lib/route.js";
import InAppNavigation from "../components/InAppNavigation.jsx";

const GPS_INTERVAL_MS = 8000;
// Set when the driver switches location off by hand, so a page refresh keeps it off until next sign-in.
const MANUAL_OFF_KEY = "outingmate.driverLocationOff";

function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This browser does not support location sharing."));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 20000,
      maximumAge: 0,
    });
  });
}

function geolocationMessage(error) {
  if (error?.code === 1) {
    if (!window.isSecureContext) return "Your phone blocks location on this test link (it is not https). Live location will work on the secure https address of OutingMate.";
    return "Location permission is off. On iPhone: Settings → Privacy & Security → Location Services → your browser → While Using. On Android: tap the lock icon in the address bar → Permissions → Location. Then switch Live location on again.";
  }
  if (error?.code === 2) return "Your device could not determine its location. Move to an open area and try again.";
  if (error?.code === 3) return "Finding your location took too long. Check GPS and try again.";
  return error?.message || "Location sharing could not start.";
}

function formatTime(value) {
  if (!value) return "—";
  return new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export default function DriverDashboard() {
  const { user, signOut } = useAuth();
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [workingTrip, setWorkingTrip] = useState(null);
  const [workingPickup, setWorkingPickup] = useState(null);
  const [sharingTrip, setSharingTrip] = useState(null);
  const [gpsError, setGpsError] = useState("");
  const [parkedNotice, setParkedNotice] = useState(""); // server turned location off: no movement for an hour
  const [pageError, setPageError] = useState("");
  const [lastSentAt, setLastSentAt] = useState(null);
  const [driverPoint, setDriverPoint] = useState(null); // last position sent, for the pickup order
  const watchIdRef = useRef(null);
  const intervalIdRef = useRef(null);
  const latestPositionRef = useRef(null);
  const sendingRef = useRef(false);
  const autoStartAttemptedRef = useRef(false);
  const [hasRides, setHasRides] = useState(false); // also a passenger on another outing

  const loadTrips = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setPageError("");
    try {
      const result = await apiRequest("/assignments/my-outing/");
      // Only the cars this person is captain of (they may ride in another car as a passenger).
      setTrips(result.filter((trip) => (trip.my_role || "captain") === "captain"));
      setHasRides(result.some((trip) => trip.my_role === "passenger"));
    } catch (error) {
      setPageError(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadTrips(); }, [loadTrips]);
  // Fallback for missed live messages: check again every 20 s while the page is visible.
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") loadTrips(true); }, 20000);
    return () => window.clearInterval(timer);
  }, [loadTrips]);

  // Live: reload quietly when a pickup changes, e.g. an employee taps "I'm at the pickup point".
  const outingKey = useMemo(() => [...new Set(trips.map((trip) => trip.outing.id))].sort((a, b) => a - b).join(","), [trips]);
  useEffect(() => {
    const ids = outingKey ? outingKey.split(",").map(Number) : [];
    if (!ids.length) return undefined;
    const base = (import.meta.env.VITE_WS_BASE_URL || `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.hostname}:8001/ws`).replace(/\/$/, "");
    let mounted = true;
    const sockets = new Set();
    const timers = new Set();
    const connect = (outingId) => {
      const session = getStoredSession();
      if (!mounted || !session?.access) return;
      const socket = new WebSocket(`${base}/outings/${outingId}/?access_token=${encodeURIComponent(session.access)}`);
      sockets.add(socket);
      socket.onmessage = (event) => {
        try { if (JSON.parse(event.data).type === "pickups_changed") loadTrips(true); } catch { /* ignore */ }
      };
      socket.onclose = () => {
        sockets.delete(socket);
        if (!mounted) return;
        const timer = window.setTimeout(() => { timers.delete(timer); connect(outingId); }, 4000);
        timers.add(timer);
      };
    };
    ids.forEach(connect);
    return () => { mounted = false; timers.forEach((timer) => window.clearTimeout(timer)); sockets.forEach((socket) => socket.close()); };
  }, [outingKey, loadTrips]);

  // Pick up pickup points the admin changes: every 30 seconds and when the driver comes back to the page.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") loadTrips(true); };
    const timer = window.setInterval(refresh, 30000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadTrips]);

  const stopBrowserWatcher = useCallback(() => {
    if (watchIdRef.current !== null) navigator.geolocation?.clearWatch(watchIdRef.current);
    if (intervalIdRef.current !== null) window.clearInterval(intervalIdRef.current);
    watchIdRef.current = null;
    intervalIdRef.current = null;
    latestPositionRef.current = null;
    sendingRef.current = false;
  }, []);

  useEffect(() => () => stopBrowserWatcher(), [stopBrowserWatcher]);

  // Keep the phone screen on while live location is on: browsers pause GPS once the screen locks.
  useEffect(() => {
    if (!sharingTrip || !("wakeLock" in navigator)) return undefined;
    let lock = null;
    let stopped = false;
    const acquire = async () => {
      if (stopped || document.visibilityState !== "visible" || lock) return;
      try {
        lock = await navigator.wakeLock.request("screen");
        lock.addEventListener("release", () => { lock = null; });
      } catch {
        // Not allowed right now (for example low battery mode); sharing still works while the screen is on.
      }
    };
    // The browser drops the lock when the page is hidden; take it again when the driver comes back.
    const onVisible = () => { if (document.visibilityState === "visible") acquire(); };
    acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisible);
      lock?.release().catch(() => {});
    };
  }, [sharingTrip]);

  // Closing or leaving the page stops live sharing; signing in again restarts it.
  useEffect(() => {
    if (!sharingTrip) return undefined;
    const onPageHide = () => pauseTripOnPageClose(sharingTrip);
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [sharingTrip]);

  const sendPosition = useCallback(async (outingVehicleId, position) => {
    if (!position || sendingRef.current) return;
    sendingRef.current = true;
    try {
      await apiRequest("/tracking/location/", {
        method: "POST",
        body: JSON.stringify({
          outing_vehicle: outingVehicleId,
          latitude: position.coords.latitude.toFixed(6),
          longitude: position.coords.longitude.toFixed(6),
          accuracy_meters: position.coords.accuracy,
          recorded_at: new Date(position.timestamp).toISOString(),
        }),
      });
      setLastSentAt(new Date());
      setDriverPoint([position.coords.latitude, position.coords.longitude]);
      setGpsError("");
    } catch (error) {
      // Parked for an hour: the server turned location off. Stop sending until the driver turns it on.
      if (/hasn't moved for an hour/i.test(error.message || "")) {
        stopBrowserWatcher();
        sessionStorage.setItem(MANUAL_OFF_KEY, "1");
        setSharingTrip(null);
        setTrips((current) => current.map((item) => item.outing_vehicle_id === outingVehicleId ? { ...item, trip_status: "not_started" } : item));
        setParkedNotice(error.message);
        setGpsError("");
        return;
      }
      // The server switches a car off after 20 minutes of silence (e.g. the screen was off).
      // If the driver didn't turn it off themselves, switch it back on and resend this fix.
      if (/start the assigned trip/i.test(error.message || "") && !sessionStorage.getItem(MANUAL_OFF_KEY)) {
        try {
          await apiRequest("/tracking/start/", { method: "POST", body: JSON.stringify({ outing_vehicle: outingVehicleId }) });
          await apiRequest("/tracking/location/", {
            method: "POST",
            body: JSON.stringify({
              outing_vehicle: outingVehicleId,
              latitude: position.coords.latitude.toFixed(6),
              longitude: position.coords.longitude.toFixed(6),
              accuracy_meters: position.coords.accuracy,
              recorded_at: new Date(position.timestamp).toISOString(),
            }),
          });
          setLastSentAt(new Date());
          setDriverPoint([position.coords.latitude, position.coords.longitude]);
          setGpsError("");
          return;
        } catch (retryError) {
          setGpsError(retryError.message || "The latest GPS update could not be sent.");
          return;
        }
      }
      setGpsError(error.message || "The latest GPS update could not be sent.");
    } finally {
      sendingRef.current = false;
    }
  }, [stopBrowserWatcher]);

  const beginBrowserWatcher = useCallback((outingVehicleId, firstPosition) => {
    latestPositionRef.current = firstPosition;
    setSharingTrip(outingVehicleId);
    setLastSentAt(new Date());
    setGpsError("");

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => { latestPositionRef.current = position; },
      (error) => { setGpsError(geolocationMessage(error)); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 },
    );
    intervalIdRef.current = window.setInterval(() => {
      sendPosition(outingVehicleId, latestPositionRef.current);
    }, GPS_INTERVAL_MS);
  }, [sendPosition]);

  async function startTrip(trip) {
    setWorkingTrip(trip.outing_vehicle_id);
    setGpsError("");
    try {
      // This GPS request runs only after the driver presses Start Trip.
      const firstPosition = await getCurrentPosition();
      await apiRequest("/tracking/start/", {
        method: "POST",
        body: JSON.stringify({ outing_vehicle: trip.outing_vehicle_id }),
      });
      await sendPosition(trip.outing_vehicle_id, firstPosition);
      beginBrowserWatcher(trip.outing_vehicle_id, firstPosition);
      setTrips((current) => current.map((item) => item.outing_vehicle_id === trip.outing_vehicle_id
        ? { ...item, trip_status: "active" } : item));
    } catch (error) {
      setGpsError(error?.code ? geolocationMessage(error) : error.message);
    } finally {
      setWorkingTrip(null);
    }
  }

  useEffect(() => {
    if (loading || autoStartAttemptedRef.current || sessionStorage.getItem(MANUAL_OFF_KEY)) return;
    const activeTrips = trips.filter((trip) => trip.trip_status === "active");
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
    // On sign-in, share location for the driver's nearest upcoming trip (today first).
    const upcoming = trips.filter((trip) => trip.outing.date >= today
      && ["scheduled", "active"].includes(trip.outing.status)
      && ["not_started", "stopped"].includes(trip.trip_status));
    const nextDate = upcoming.map((trip) => trip.outing.date).sort()[0];
    const candidates = activeTrips.length ? activeTrips : upcoming.filter((trip) => trip.outing.date === nextDate);
    if (!candidates.length) return;
    if (candidates.length > 1) {
      setGpsError("You have more than one trip on the same day. Choose the car you are driving and start that trip.");
      return;
    }
    autoStartAttemptedRef.current = true;
    startTrip(candidates[0]);
  }, [loading, trips, user?.role]);

  async function turnOff(trip) {
    setWorkingTrip(trip.outing_vehicle_id);
    setGpsError("");
    stopBrowserWatcher();
    setSharingTrip(null);
    sessionStorage.setItem(MANUAL_OFF_KEY, "1");
    try {
      await apiRequest("/tracking/pause/", {
        method: "POST",
        body: JSON.stringify({ outing_vehicle: trip.outing_vehicle_id }),
      });
      setTrips((current) => current.map((item) => item.outing_vehicle_id === trip.outing_vehicle_id
        ? { ...item, trip_status: "not_started" } : item));
    } catch (error) {
      setGpsError(error.message || "Location sharing could not be turned off.");
    } finally {
      setWorkingTrip(null);
    }
  }

  function turnOn(trip) {
    sessionStorage.removeItem(MANUAL_OFF_KEY);
    setParkedNotice("");
    startTrip(trip);
  }

  async function handleSignOut() {
    stopBrowserWatcher();
    sessionStorage.removeItem(MANUAL_OFF_KEY);
    setSharingTrip(null);
    await signOut();
  }

  // "waiting" here means: the captain is at this pickup point and waiting (tap again to undo).
  async function updatePickup(trip, passenger, status) {
    setWorkingPickup(passenger.pickup_id);
    setGpsError("");
    try {
      const body = status === "waiting" ? { captain_waiting: !(passenger.pickup_status === "waiting" && passenger.captain_waiting_since) } : { status };
      const result = await apiRequest(`/pickups/${passenger.pickup_id}/status/`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setTrips((current) => current.map((item) => item.outing_vehicle_id !== trip.outing_vehicle_id ? item : {
        ...item,
        passengers: item.passengers.map((row) => row.pickup_id === passenger.pickup_id
          ? { ...row, pickup_status: result.pickup_status, captain_waiting_since: result.captain_waiting_since, passenger_waiting_since: result.passenger_waiting_since } : row),
      }));
    } catch (error) {
      setGpsError(error.message || "Pickup status could not be updated.");
    } finally {
      setWorkingPickup(null);
    }
  }

  // Suggested pickup order for the car whose location is on.
  const route = usePickupRoute(trips.find((trip) => trip.outing_vehicle_id === sharingTrip), sharingTrip ? driverPoint : null);

  // In-app navigation: the captain stays in this app, so live location keeps being shared.
  const [nav, setNav] = useState(null); // { tripId, startId }
  const [navChoice, setNavChoice] = useState(null); // { trip, startId, googleUrl }: asking in-app or Google Maps
  // Navigate asks first: navigation in this app (live location keeps sharing) or Google Maps (live traffic).
  function askNavigation(trip, startId, point, address) {
    setNavChoice({ trip, startId, googleUrl: directionsUrl(point?.[0], point?.[1], address) });
  }
  function openNavigation(trip, startId) {
    if (sharingTrip !== trip.outing_vehicle_id && workingTrip !== trip.outing_vehicle_id) startTrip(trip); // turn live location on
    setNav({ tripId: trip.outing_vehicle_id, startId });
  }
  const navTrip = nav ? trips.find((trip) => trip.outing_vehicle_id === nav.tripId) : null;
  const navStops = !navTrip ? [] : [
    ...navTrip.passengers
      .filter((passenger) => passenger.pickup_status === "waiting" && toPoint(passenger.pickup_latitude, passenger.pickup_longitude))
      .sort((a, b) => (route?.byPickup.get(a.pickup_id)?.order ?? 999) - (route?.byPickup.get(b.pickup_id)?.order ?? 999))
      .map((passenger) => ({ id: `p${passenger.pickup_id}`, kind: "pickup", name: passenger.name, address: passenger.pickup_address, point: toPoint(passenger.pickup_latitude, passenger.pickup_longitude), passenger })),
    ...(toPoint(navTrip.outing.destination_latitude, navTrip.outing.destination_longitude)
      ? [{ id: "dest", kind: "destination", name: navTrip.outing.destination || "Destination", address: navTrip.outing.destination, point: toPoint(navTrip.outing.destination_latitude, navTrip.outing.destination_longitude) }] : []),
  ];

  return (
    <main className="app-shell">
      {/* No longer captain (admin moved the captain) but still riding: go to the rider screen by itself. */}
      {!loading && !trips.length && hasRides && <Navigate to="/employee" replace />}
      <header className="app-topbar">
        <Link className="brand" to="/"><span className="brand-mark">O</span><span>outingmate</span></Link>
        <div className="topbar-user">
          <span className="avatar">{user.name?.slice(0, 1).toUpperCase()}</span>
          <span className="user-name">{user.name}</span>
          {user.role === "admin" ? <Link className="text-button" to="/admin">Admin panel</Link> : hasRides && <Link className="text-button" to="/employee">My rides</Link>}
          <button className="text-button" onClick={handleSignOut}>Sign out</button>
        </div>
      </header>

      <section className="dashboard-wrap driver-wrap">
        <h1 className="driver-page-title">You are the captain</h1>

        {pageError && <div className="notice notice-error" role="alert">{pageError}</div>}
        {parkedNotice && <div className="notice driver-parked-notice" role="status">⏸ {parkedNotice}<button onClick={() => setParkedNotice("")} aria-label="Close">×</button></div>}
        {gpsError && <div className="notice notice-error driver-gps-error" role="alert">{gpsError}</div>}

        {loading ? <section className="empty-panel"><span className="spinner spinner-dark" /><p>Loading your assigned trips…</p></section>
          : trips.length === 0 ? <section className="empty-panel"><div className="empty-icon">↗︎</div>
            <span className="eyebrow">NOT A CAPTAIN RIGHT NOW</span><h2>You are not the captain of any car.</h2>
            <p>When the admin makes you captain of a car, it appears here with your passengers' pickups and the button to share live location.</p></section>
            : <div className="driver-trip-list">{trips.map((trip) => {
              const isSharing = sharingTrip === trip.outing_vehicle_id;
              const isActive = trip.trip_status === "active";
                            const activeElsewhere = trips.some((item) => item.trip_status === "active" && item.outing_vehicle_id !== trip.outing_vehicle_id);
              const busy = workingTrip === trip.outing_vehicle_id;
              return <article className="driver-trip-card" key={trip.outing_vehicle_id}>
                <div className="trip-card-head">
                  <div><span className="eyebrow">{trip.outing.date}{trip.outing.departure_time ? ` · ${formatTime(trip.outing.departure_time)}` : ""}</span><h2>{trip.outing.name}</h2></div>
                  <div className={`location-switch-card head-switch${isSharing ? " is-on" : ""}`}>
                    <div className="location-switch-text">
                      <strong>Live location</strong>
                      <small>{busy ? "Getting your location…" : isSharing ? (lastSentAt ? `On · ${formatTime(lastSentAt)}` : "On") : activeElsewhere ? "On for your other car" : "Off"}</small>
                    </div>
                    <button type="button" role="switch" aria-checked={isSharing} aria-label="Live location"
                      className={`location-switch${isSharing ? " is-on" : ""}`} disabled={busy || (activeElsewhere && !isSharing)}
                      onClick={() => (isSharing ? turnOff(trip) : turnOn(trip))}>
                      <span className="location-switch-knob">{busy ? <span className="spinner" /> : null}</span>
                      <span className="location-switch-label">{isSharing ? "ON" : "OFF"}</span>
                    </button>
                  </div>
                </div>
                <div className="driver-trip-grid">
                  <section className="driver-trip-main">
                    {trip.outing.destination && <div className="destination-block"><span className="trip-route-icon"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" /><circle cx="12" cy="10" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg></span><div><small>DESTINATION</small><strong>{trip.outing.destination}</strong>{toPoint(trip.outing.destination_latitude, trip.outing.destination_longitude) ? <button type="button" className="dest-navigate" onClick={() => askNavigation(trip, "dest", toPoint(trip.outing.destination_latitude, trip.outing.destination_longitude), trip.outing.destination)}><svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M3 9.5 17 3l-6.5 14-1.8-5.7L3 9.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>Navigate</button> : <a className="dest-navigate" href={directionsUrl(trip.outing.destination_latitude, trip.outing.destination_longitude, trip.outing.destination)} target="_blank" rel="noreferrer"><svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M3 9.5 17 3l-6.5 14-1.8-5.7L3 9.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>Google Maps</a>}</div></div>}
                    <div className="driver-info-grid">
                      <div><small>CAR</small><strong>{trip.vehicle.name}</strong></div>
                      <div><small>PASSENGERS</small><strong>{trip.passengers.length}</strong></div>
                      {(trip.outing.departure_location || trip.outing.departure_time) && <div><small>DEPARTURE FROM</small><strong>{trip.outing.departure_location || "—"}</strong>{trip.outing.departure_time && <span>{formatTime(trip.outing.departure_time)}</span>}</div>}
                      {trip.outing.expected_return_time && <div><small>EXPECTED RETURN</small><strong>{formatTime(trip.outing.expected_return_time)}</strong></div>}
                    </div>

                    <div className="passenger-section">
                      <div className="section-heading"><h3>Passenger pickups</h3><span>{trip.passengers.length} {trip.passengers.length === 1 ? "passenger" : "passengers"}</span></div>
                      {(() => {
                        const tripRoute = route && route.tripId === trip.outing_vehicle_id ? route : null;
                        const url = tripRoute ? fullRouteUrl(tripRoute.origin, tripRoute.plan) : null;
                        const waitingCount = trip.passengers.filter((passenger) => passenger.pickup_status === "waiting").length;
                        if (!waitingCount) return null;
                        if (!tripRoute) return <p className="route-hint">{sharingTrip === trip.outing_vehicle_id ? "Working out the best pickup order…" : "Turn on live location to see the best pickup order."}</p>;
                        return <div className="route-summary">
                          <div><strong>Best pickup order</strong><span>{tripRoute.plan.length ? `About ${tripRoute.plan[tripRoute.plan.length - 1].totalKm.toFixed(1)} km to collect everyone · ${timeRange(tripRoute.plan[tripRoute.plan.length - 1].etaMinutes)}` : "Pin pickups on the map to plan the order"}</span></div>
                          {url && <a className="route-open" href={url} target="_blank" rel="noreferrer">Open full route</a>}
                        </div>;
                      })()}
                      {trip.passengers.length ? <div className="pickup-list">{(() => {
                        // Waiting passengers in the suggested order, then unpinned ones, then those already done.
                        const tripRoute = route && route.tripId === trip.outing_vehicle_id ? route : null;
                        const rank = (passenger, index) => {
                          if (passenger.pickup_status !== "waiting") return 1000 + index;
                          const stop = tripRoute?.byPickup.get(passenger.pickup_id);
                          return stop ? stop.order : 500 + index;
                        };
                        return trip.passengers.map((passenger, index) => ({ passenger, rank: rank(passenger, index) })).sort((a, b) => a.rank - b.rank)
                          .map(({ passenger }) => ({ passenger, stop: tripRoute?.byPickup.get(passenger.pickup_id) }));
                      })().map(({ passenger, stop }, index) => <div className={`pickup-row${stop?.order === 1 ? " is-next" : ""}${passenger.pickup_status === "waiting" && passenger.passenger_waiting_since ? " is-them-waiting" : ""}`} key={passenger.pickup_id ?? `${passenger.name}-${index}`}>
                        <span className="pickup-index">{index + 1}</span>
                        <div className="pickup-person"><strong>{passenger.name}{stop?.order === 1 && <em className="next-tag">NEXT</em>}</strong>
                          {stop && <b className="route-distance">{stop.order === 1 ? `${stop.legKm.toFixed(1)} km from you` : `+${stop.legKm.toFixed(1)} km after previous`}</b>}
                          {passenger.pickup_status === "waiting" && passenger.passenger_waiting_since && <b className="wait-signal is-them">⏳ {passenger.name.split(" ")[0]} is at the pickup point, waiting for you · since {formatTime(passenger.passenger_waiting_since)}</b>}
                          {passenger.pickup_status === "waiting" && passenger.captain_waiting_since && <b className="wait-signal is-you">🚐 {passenger.name.split(" ")[0]} can see you are waiting at the pickup point · since {formatTime(passenger.captain_waiting_since)}</b>}
                          {!stop && passenger.pickup_status === "waiting" && !passenger.pickup_latitude && <b className="route-distance no-pin">No map pin · not in the order</b>}<span>{passenger.pickup_address || (passenger.pickup_latitude ? "Pinned on map" : "No pickup point set")}</span>
                          {passenger.pickup_status === "waiting" && (toPoint(passenger.pickup_latitude, passenger.pickup_longitude)
                            ? <button type="button" className="navigate-button" onClick={() => askNavigation(trip, `p${passenger.pickup_id}`, toPoint(passenger.pickup_latitude, passenger.pickup_longitude), passenger.pickup_address)}>
                              <svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M3 9.5 17 3l-6.5 14-1.8-5.7L3 9.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>Navigate</button>
                            : directionsUrl(null, null, passenger.pickup_address) && <a className="navigate-button" href={directionsUrl(null, null, passenger.pickup_address)} target="_blank" rel="noreferrer">
                              <svg viewBox="0 0 20 20" width="13" height="13" aria-hidden="true"><path d="M3 9.5 17 3l-6.5 14-1.8-5.7L3 9.5Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" /></svg>Google Maps</a>)}</div>
                        {passenger.pickup_time && <div className="pickup-time"><small>PICKUP</small><strong>{formatTime(passenger.pickup_time)}</strong></div>}
                        <div className="pickup-state">
                          <div className="pickup-segment" role="radiogroup" aria-label={`Pickup status for ${passenger.name}`}>
                            {[["waiting", "Waiting"], ["picked_up", "Picked up"]].map(([value, label]) => {
                              // Waiting is lit only once the captain says they are at this pickup point.
                              const selected = value === "waiting" ? passenger.pickup_status === "waiting" && Boolean(passenger.captain_waiting_since) : passenger.pickup_status === value;
                              return <button key={value} type="button" role="radio" aria-checked={selected}
                                className={`seg-${value}${selected ? " is-selected" : ""}`}
                                title={value === "waiting" ? (selected ? "Tap again if you are not at the pickup point" : `Tell ${passenger.name.split(" ")[0]} you are at the pickup point, waiting`) : undefined}
                                disabled={workingPickup === passenger.pickup_id}
                                onClick={() => (value === "waiting" || passenger.pickup_status !== value) && updatePickup(trip, passenger, value)}>{label}</button>; })}
                          </div>
                        </div>
                      </div>)}</div> : <p className="no-passengers">No passengers assigned yet.</p>}
                    </div>
                    <p className="gps-note">Keep OutingMate open while driving for steady GPS updates.</p>
                  </section>

                </div>
              </article>;
            })}</div>}
      </section>
    {navChoice && <div className="nav-choice-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setNavChoice(null); }}>
      <div className="nav-choice" role="dialog" aria-label="Choose navigation">
        <strong>How do you want to navigate?</strong>
        <button type="button" className="nav-choice-option is-app" onClick={() => { openNavigation(navChoice.trip, navChoice.startId); setNavChoice(null); }}>
          <b>🧭 Navigate in this app</b><span>Your live location keeps sharing with passengers. No live traffic.</span></button>
        {navChoice.googleUrl && <a className="nav-choice-option" href={navChoice.googleUrl} target="_blank" rel="noreferrer" onClick={() => setNavChoice(null)}>
          <b>🗺️ Open Google Maps</b><span>Live traffic and voice. Your live location pauses while you are in Google Maps.</span></a>}
        <button type="button" className="nav-choice-cancel" onClick={() => setNavChoice(null)}>Cancel</button>
      </div>
    </div>}
    {navTrip && navStops.length > 0 && <InAppNavigation stops={navStops} startId={nav.startId} live={sharingTrip === navTrip.outing_vehicle_id}
        onWaiting={(stop) => updatePickup(navTrip, stop.passenger, "waiting")} onPickedUp={(stop) => updatePickup(navTrip, stop.passenger, "picked_up")}
        onClose={() => setNav(null)} />}
    </main>
  );
}

