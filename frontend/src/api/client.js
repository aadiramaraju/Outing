const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || `http://${window.location.hostname}:8001/api`).replace(/\/$/, "");
const SESSION_KEY = "outingmate.session";
let refreshInFlight;

export function getStoredSession() {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

export function storeSession(session) {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearStoredSession() {
  sessionStorage.removeItem(SESSION_KEY);
}

async function readResponse(response) {
  if (response.status === 204) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 429) {
      const seconds = Number(String(body?.detail || "").match(/(\d+) second/)?.[1]);
      const wait = seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : seconds ? `${seconds} seconds` : "a moment";
      throw new Error(`Too many attempts. Please wait ${wait} and try again.`);
    }
    const message = body?.detail || Object.values(body || {}).flat().find((value) => typeof value === "string") || "Request failed.";
    throw new Error(message);
  }
  return body;
}

const REQUEST_TIMEOUT_MS = 15000;

// fetch that gives up after 15s with a clear message instead of hanging when the server is unreachable.
async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error.name === "AbortError") throw new Error("The server is taking too long to respond. Check your connection and try again.");
    throw new Error("Can't reach the OutingMate server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
}

async function refreshAccessToken() {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      const session = getStoredSession();
      if (!session?.refresh) throw new Error("Your session has expired. Please sign in again.");
      const response = await fetchWithTimeout(`${API_BASE_URL}/auth/refresh/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh: session.refresh }),
      });
      if (response.status === 401) {
        // Signed out on the server (logout elsewhere, or all sessions ended): back to the sign-in page.
        clearStoredSession();
        window.location.assign("/login");
        throw new Error("Your session has ended. Please sign in again.");
      }
      const tokens = await readResponse(response);
      const nextSession = { ...session, ...tokens };
      storeSession(nextSession);
      return nextSession.access;
    })().finally(() => {
      refreshInFlight = undefined;
    });
  }
  return refreshInFlight;
}

export async function apiRequest(path, options = {}) {
  const session = getStoredSession();
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (!options.public && session?.access) headers.set("Authorization", `Bearer ${session.access}`);

  let response = await fetchWithTimeout(`${API_BASE_URL}${path}`, { ...options, headers });
  if (response.status === 401 && !options.public && session?.refresh && !options.didRefresh) {
    const access = await refreshAccessToken();
    headers.set("Authorization", `Bearer ${access}`);
    response = await fetchWithTimeout(`${API_BASE_URL}${path}`, { ...options, headers, didRefresh: true });
  }
  return readResponse(response);
}

export async function login(identifier) {
  return apiRequest("/auth/login/", {
    method: "POST",
    public: true,
    body: JSON.stringify({ identifier }),
  });
}

export async function logout() {
  const session = getStoredSession();
  if (!session?.refresh || !session?.access) return;
  {
    // Signing out stops live location for any car this person is captain of.
    try {
      const trips = await apiRequest("/assignments/my-outing/");
      await Promise.allSettled(trips.filter((trip) => trip.trip_status === "active" && (trip.my_role || "captain") === "captain").map((trip) => apiRequest("/tracking/pause/", {
        method: "POST",
        body: JSON.stringify({ outing_vehicle: trip.outing_vehicle_id }),
      })));
    } catch {
      // Continue sign-out if trip status cannot be reached.
    }
  }
  try {
    await apiRequest("/auth/logout/", {
      method: "POST",
      body: JSON.stringify({ refresh: session.refresh }),
    });
  } catch {
    // Clear local state even if the network is unavailable or the token expired.
  }
}



// Fire-and-forget pause used when a driver closes the page without signing out.
export function pauseTripOnPageClose(outingVehicleId) {
  const session = getStoredSession();
  if (!session?.access || !outingVehicleId) return;
  try {
    fetch(`${API_BASE_URL}/tracking/pause/`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access}` },
      body: JSON.stringify({ outing_vehicle: outingVehicleId }),
    });
  } catch {
    // The page is closing; nothing else to do.
  }
}
