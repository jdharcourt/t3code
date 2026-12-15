import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { pixelScenes } from "./pixelScenes";

export const spotifyRedirect = "http://127.0.0.1:43821/spotify/callback";
const clientPattern = /^[a-f0-9]{32}$/i;
const tokenPattern = /^[\x21-\x7e]{1,8192}$/;
const Credentials = Schema.Struct({
  clientId: Schema.String.check(Schema.isPattern(clientPattern)),
  refreshToken: Schema.String.check(Schema.isPattern(tokenPattern)),
});
const decodeLogin = Schema.decodeSync(Schema.fromJsonString(Credentials));
const tokenResponse = Schema.decodeUnknownSync(
  Schema.Struct({
    access_token: Schema.String.check(Schema.isPattern(tokenPattern)),
    refresh_token: Schema.optionalKey(Schema.String.check(Schema.isPattern(tokenPattern))),
    expires_in: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86400 })),
  }),
);

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export async function beginSpotify(clientId: string) {
  if (!clientPattern.test(clientId)) throw new Error("Invalid client ID");
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(64)));
  const state = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: spotifyRedirect,
    scope: "user-read-playback-state",
    state,
    code_challenge_method: "S256",
    code_challenge: base64Url(new Uint8Array(challenge)),
  });
  return {
    clientId,
    verifier,
    state,
    expires: Date.now() + 300000,
    url: "https://accounts.spotify.com/authorize?" + params.toString(),
  };
}

type Login = Awaited<ReturnType<typeof beginSpotify>>;

export function spotifyCode(login: Login, callback: string) {
  if (
    callback.length > 4096 ||
    Date.now() > login.expires ||
    !callback.startsWith(spotifyRedirect + "?")
  )
    return null;
  const url = new URL(callback);
  const params = url.searchParams;
  const code = params.get("code");
  if (
    url.hash ||
    params.has("error") ||
    params.getAll("state").length !== 1 ||
    params.get("state") !== login.state ||
    params.getAll("code").length !== 1 ||
    !code ||
    !/^[a-zA-Z0-9._~-]{1,3072}$/.test(code)
  )
    return null;
  return code;
}

type SealedLogin = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; encrypted: ArrayBuffer };

function storedLogin(value?: SealedLogin | null) {
  return new Promise<SealedLogin | null>((resolve, reject) => {
    const request = indexedDB.open("waypost:spotify", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("session", value === undefined ? "readonly" : "readwrite");
      const store = tx.objectStore("session");
      const read = value === undefined ? store.get("login") : null;
      if (value === null) store.delete("login");
      else if (value !== undefined) store.put(value, "login");
      tx.oncomplete = () => {
        db.close();
        resolve(read?.result ?? null);
      };
      tx.onabort = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

let access: { token: string; expires: number } | null = null;
const expired = new Error("Authorization expired");
const blocked = new Error("Playback unavailable");
let retryAt = 0;

async function request(url: string, signal: AbortSignal, options: RequestInit) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
  });
  if (res.status === 429) {
    const seconds = Number(res.headers.get("Retry-After"));
    retryAt =
      Date.now() + 1000 * (Number.isFinite(seconds) ? Math.max(30, Math.min(seconds, 86400)) : 60);
  }
  return res;
}

async function obtainToken(clientId: string, grant: Record<string, string>, signal: AbortSignal) {
  const res = await request("https://accounts.spotify.com/api/token", signal, {
    method: "POST",
    body: new URLSearchParams({ client_id: clientId, ...grant }),
  });
  if (res.status === 400 || res.status === 401) throw expired;
  if (!res.ok) throw blocked;
  const data = tokenResponse(await res.json());
  if (data.refresh_token) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const input = JSON.stringify({ clientId, refreshToken: data.refresh_token });
    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(input),
    );
    signal.throwIfAborted();
    await storedLogin({ key, iv, encrypted });
  } else if (!grant.refresh_token) throw expired;
  signal.throwIfAborted();
  access = { token: data.access_token, expires: Date.now() + data.expires_in * 1000 - 30000 };
  return access.token;
}

export async function connectSpotify(login: Login, callback: string, signal: AbortSignal) {
  const code = spotifyCode(login, callback);
  if (!code) throw expired;
  await navigator.locks.request("waypost:spotify", { signal }, () =>
    obtainToken(
      login.clientId,
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: spotifyRedirect,
        code_verifier: login.verifier,
      },
      signal,
    ),
  );
  retryAt = 0;
}

async function currentToken(signal: AbortSignal) {
  if (access && access.expires > Date.now()) return access.token;
  return navigator.locks.request("waypost:spotify", { signal }, async () => {
    const saved = await storedLogin();
    if (!saved) throw expired;
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: saved.iv },
      saved.key,
      saved.encrypted,
    );
    const login = decodeLogin(new TextDecoder().decode(raw));
    return obtainToken(
      login.clientId,
      { grant_type: "refresh_token", refresh_token: login.refreshToken },
      signal,
    );
  });
}

export function playingPlaylist(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("is_playing" in value) ||
    value.is_playing !== true ||
    !("context" in value)
  )
    return null;
  const context = value.context;
  if (
    !context ||
    typeof context !== "object" ||
    !("type" in context) ||
    context.type !== "playlist" ||
    !("uri" in context) ||
    typeof context.uri !== "string"
  )
    return null;
  return /^spotify:playlist:([a-zA-Z0-9]{22})$/.exec(context.uri)?.[1] ?? null;
}

export function coverUrl(data: unknown) {
  if (!Array.isArray(data)) return null;
  for (const image of data.slice(0, 12)) {
    if (typeof image?.url !== "string" || image.url.length > 2048 || !URL.canParse(image.url))
      continue;
    const url = new URL(image.url);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.hostname === "i.scdn.co" ||
        url.hostname.endsWith(".spotifycdn.com") ||
        url.hostname.endsWith(".scdn.co"))
    )
      return url.href;
  }
  return null;
}

type Playlist = {
  id: string;
  key: string;
  cover: string | null;
  seed: number;
  scene: (typeof pixelScenes)[number];
};
type Status = "checking" | "idle" | "unavailable" | "expired" | "playing";
let snapshot: { status: Status; playlist: Playlist | null } = {
  status: "checking",
  playlist: null,
};
const subscribers = new Set<() => void>();
let timer: number | undefined;
let controller: AbortController | null = null;

function publish(status: Status, playlist: Playlist | null = null) {
  if (snapshot.status === status && snapshot.playlist === playlist) return;
  snapshot = { status, playlist };
  for (const listener of subscribers) listener();
}

async function checkPlayback(signal: AbortSignal) {
  const player = "https://api.spotify.com/v1/me/player";
  let token = await currentToken(signal);
  let response = await request(player, signal, { headers: { Authorization: "Bearer " + token } });
  if (response.status === 401) {
    access = null;
    token = await currentToken(signal);
    response = await request(player, signal, { headers: { Authorization: "Bearer " + token } });
  }
  if (response.status === 401) throw expired;
  if (!response.ok) throw blocked;
  const id = response.status === 204 ? null : playingPlaylist(await response.json());
  signal.throwIfAborted();
  if (!id) return publish("idle");
  if (snapshot.playlist?.id === id) return;
  const digest = new DataView(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id)));
  const key = base64Url(new Uint8Array(digest.buffer, 0, 16));
  const seed = digest.getUint32(0) % 1000000;
  let cover = null;
  try {
    const result = await request("https://api.spotify.com/v1/playlists/" + id + "/images", signal, {
      headers: { Authorization: "Bearer " + token },
    });
    if (result.ok) cover = coverUrl(await result.json());
  } catch {
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  publish("playing", {
    id,
    key,
    cover,
    seed,
    scene: pixelScenes[digest.getUint8(4) % pixelScenes.length]!,
  });
}

function poll() {
  window.clearTimeout(timer);
  if (document.hidden || !subscribers.size || controller) return;
  if (Date.now() < retryAt) {
    timer = window.setTimeout(poll, retryAt - Date.now());
    return;
  }
  const task = new AbortController();
  controller = task;
  void checkPlayback(task.signal)
    .catch((error: unknown) => {
      if (!task.signal.aborted) publish(error === expired ? "expired" : "unavailable");
    })
    .finally(() => {
      if (controller !== task) return;
      controller = null;
      if (snapshot.status !== "expired")
        timer = window.setTimeout(poll, snapshot.status === "unavailable" ? 60000 : 30000);
    });
}

function subscribe(listener: () => void) {
  subscribers.add(listener);
  if (subscribers.size === 1) {
    document.addEventListener("visibilitychange", poll);
    poll();
  }
  return () => {
    subscribers.delete(listener);
    if (subscribers.size) return;
    document.removeEventListener("visibilitychange", poll);
    window.clearTimeout(timer);
    controller?.abort();
    controller = null;
    snapshot = { status: "checking", playlist: null };
  };
}

function inactive() {
  return () => {};
}

export function useSpotify() {
  const [connected, setConnected] = useLocalStorage("waypost:spotify", false, Schema.Boolean);
  const playback = useSyncExternalStore(
    connected ? subscribe : inactive,
    () => snapshot,
    () => snapshot,
  );
  return {
    connected,
    setConnected,
    status: playback.status,
    playlist: connected ? playback.playlist : null,
  };
}

export async function disconnectSpotify() {
  controller?.abort();
  window.clearTimeout(timer);
  controller = null;
  access = null;
  await navigator.locks.request("waypost:spotify", () => storedLogin(null));
  publish("checking");
}
