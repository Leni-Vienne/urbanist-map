// Same-origin requests keep the session cookie first-party on localhost and over the LAN.
export function getApiUrl() {
  const origin = typeof location === "undefined" ? "" : location.origin;
  return import.meta.env.VITE_API_BASE_URL || origin;
}
