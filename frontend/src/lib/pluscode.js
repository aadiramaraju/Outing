// Google "Plus Codes" (Open Location Code), e.g. "GCG2+3FJ, Pragathi Nagar, Hyderabad" or "7J9WGCG2+3FJ".
// Decoded here, so no search service is needed. Short codes are completed using a nearby point.
const ALPHABET = "23456789CFGHJMPQRVWX";
const PAIR_RESOLUTIONS = [20, 1, 0.05, 0.0025, 0.000125];
const GRID_ROWS = 5;
const GRID_COLUMNS = 4;
const CODE_PATTERN = /(?:^|[^0-9A-Z])([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{0,7})(?![0-9A-Z])/i;

// First `length` characters of the full code for a point (used to complete a short code).
function encodePrefix(lat, lng, length) {
  let latValue = Math.min(Math.max(lat, -90), 89.9999999) + 90;
  let lngValue = (((lng + 180) % 360) + 360) % 360;
  let code = "";
  for (let pair = 0; code.length < length; pair += 1) {
    const resolution = PAIR_RESOLUTIONS[pair];
    const latDigit = Math.floor(latValue / resolution);
    const lngDigit = Math.floor(lngValue / resolution);
    latValue -= latDigit * resolution;
    lngValue -= lngDigit * resolution;
    code += ALPHABET[latDigit] + ALPHABET[lngDigit];
  }
  return code.slice(0, length);
}

// Centre of a full code like "7J9WGCG2+3FJ".
function decodeFull(code) {
  const digits = code.replace("+", "").toUpperCase();
  let lat = -90;
  let lng = -180;
  let latSize = 0;
  let lngSize = 0;
  for (let index = 0; index < Math.min(digits.length, 10); index += 2) {
    const resolution = PAIR_RESOLUTIONS[index / 2];
    lat += ALPHABET.indexOf(digits[index]) * resolution;
    lng += ALPHABET.indexOf(digits[index + 1]) * resolution;
    latSize = resolution;
    lngSize = resolution;
  }
  for (let index = 10; index < digits.length; index += 1) {
    const value = ALPHABET.indexOf(digits[index]);
    latSize /= GRID_ROWS;
    lngSize /= GRID_COLUMNS;
    lat += Math.floor(value / GRID_COLUMNS) * latSize;
    lng += (value % GRID_COLUMNS) * lngSize;
  }
  return [lat + latSize / 2, lng + lngSize / 2];
}

/** Point for a Plus Code found in `text`, or null. `near` is [lat, lng] used to complete short codes. */
export function plusCodeToPoint(text, near) {
  const match = (text || "").toUpperCase().match(CODE_PATTERN);
  if (!match) return null;
  const code = match[1];
  const beforePlus = code.indexOf("+");
  if (beforePlus % 2 !== 0 || beforePlus > 8) return null;
  if (beforePlus === 8) return decodeFull(code);
  if (!near) return null;
  // Short code: borrow the leading characters from the nearby point, then pick the nearest match.
  const padding = 8 - beforePlus;
  const resolution = 20 ** (2 - padding / 2);
  const half = resolution / 2;
  let [lat, lng] = decodeFull(encodePrefix(near[0], near[1], padding) + code);
  if (near[0] + half < lat && lat - resolution >= -90) lat -= resolution;
  else if (near[0] - half > lat && lat + resolution <= 90) lat += resolution;
  if (near[1] + half < lng) lng -= resolution;
  else if (near[1] - half > lng) lng += resolution;
  return [lat, lng];
}
