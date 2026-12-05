// Thin API client. The access token lives in sessionStorage (cleared when the
// browser session ends) and is sent as a Bearer header.
const TOKEN_KEY = "portal.token";

export const tokenStore = {
  get: () => sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY),
  set: (t, remember) => {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, t);
  },
  replace: (t) => {
    if (localStorage.getItem(TOKEN_KEY)) localStorage.setItem(TOKEN_KEY, t);
    else sessionStorage.setItem(TOKEN_KEY, t);
  },
  clear: () => {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  },
};

export class ApiError extends Error {
  constructor(status, detail, { network = false } = {}) {
    super(typeof detail === "string" ? detail : "Request failed");
    this.status = status;
    this.network = network;
  }
}

// ---- connection + activity signals (read by the banner and the top loading bar)
export const NET_EVENT = "portal:net";        // detail: { ok: boolean, offline?: boolean }
export const BUSY_EVENT = "portal:busy";      // detail: number of requests in flight
export const RETRY_EVENT = "portal:retry";    // ask failed loads to try again
const emit = (name, detail) => window.dispatchEvent(new CustomEvent(name, { detail }));
let inFlight = 0;
const busy = (d) => { inFlight = Math.max(0, inFlight + d); emit(BUSY_EVENT, inFlight); };

export const MESSAGES = {
  offline: "You're offline. Check your internet connection and try again.",
  unreachable: "Can't reach the portal right now. Check your internet connection, or try again in a moment.",
  timeout: "The portal is taking too long to respond. Please try again.",
  server: "Something went wrong on our side. Please try again in a moment.",
  unavailable: "The portal is temporarily unavailable. Please try again in a moment.",
};

function friendlyStatus(status, detail) {
  if (status === 502 || status === 503 || status === 504) return MESSAGES.unavailable;
  if (status >= 500) return MESSAGES.server;
  return detail;
}

const TIMEOUT_MS = 30000;

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

function qs(params) {
  if (!params) return "";
  const u = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") return;
    if (Array.isArray(v)) v.forEach((x) => u.append(k, x));
    else u.append(k, v);
  });
  const s = u.toString();
  return s ? `?${s}` : "";
}

export async function api(path, { method = "GET", body, params, form, timeout = TIMEOUT_MS } = {}) {
  const headers = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  if (!navigator.onLine) {
    emit(NET_EVENT, { ok: false, offline: true });
    throw new ApiError(0, MESSAGES.offline, { network: true });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  busy(+1);
  let res;
  try {
    res = await fetch(`/api${path}${qs(params)}`, { method, headers, body: payload, signal: ctrl.signal });
  } catch (e) {
    const timedOut = e?.name === "AbortError";
    emit(NET_EVENT, { ok: false, offline: !navigator.onLine });
    throw new ApiError(0, !navigator.onLine ? MESSAGES.offline : timedOut ? MESSAGES.timeout : MESSAGES.unreachable, { network: true });
  } finally {
    clearTimeout(timer);
    busy(-1);
  }
  // The server answered. Gateway errors still mean "can't reach the app".
  const gateway = res.status === 502 || res.status === 503 || res.status === 504;
  emit(NET_EVENT, { ok: !gateway });
  if (res.status === 401 && token) onUnauthorized();
  const type = res.headers.get("content-type") || "";
  const data = type.includes("application/json") ? await res.json().catch(() => null) : null;
  if (!res.ok) throw new ApiError(res.status, friendlyStatus(res.status, data?.detail || `${res.status} ${res.statusText}`), { network: gateway });
  return data;
}

// Multipart upload with progress (large videos need visible progress).
export function upload(path, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    const token = tokenStore.get();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not json */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data?.detail || "Upload failed"));
    };
    xhr.onerror = () => { emit(NET_EVENT, { ok: false, offline: !navigator.onLine }); reject(new ApiError(0, navigator.onLine ? "Upload interrupted. Check your internet connection and try again." : MESSAGES.offline, { network: true })); };
    xhr.send(form);
  });
}

// Authenticated download (files are never public).
export async function download(path, filename, { inline = false, body } = {}) {
  let res;
  busy(+1);
  try {
    const headers = { Authorization: `Bearer ${tokenStore.get()}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    res = await fetch(`/api${path}${inline ? "?inline=true" : ""}`, body !== undefined ? { method: "POST", headers, body: JSON.stringify(body) } : { headers });
  } catch {
    emit(NET_EVENT, { ok: false, offline: !navigator.onLine });
    throw new ApiError(0, navigator.onLine ? MESSAGES.unreachable : MESSAGES.offline, { network: true });
  } finally {
    busy(-1);
  }
  if (!res.ok) {
    let detail = "Download failed";
    try { detail = (await res.json()).detail; } catch { /* ignore */ }
    throw new ApiError(res.status, detail);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (inline) return url;
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "download";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return null;
}
