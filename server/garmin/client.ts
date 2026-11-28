/**
 * Garmin Connect Personal API client (https://developer.garmin.com/gc-developer-program/personal/).
 *
 * The personal API key is exchanged for a bearer token (a JWT valid for at most
 * 24 hours; there are no refresh tokens, a new token is simply requested).
 * The key and token never leave this process: they are not logged, not returned
 * by any Summit endpoint, and error messages never include response bodies.
 */
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const REFRESH_WINDOW_MS = 60 * 60 * 1000;

export type GarminErrorKind =
  | "not_configured"
  | "auth"
  | "forbidden"
  | "not_found"
  | "bad_request"
  | "rate_limit"
  | "upstream"
  | "network"
  | "schema";

export class GarminError extends Error {
  readonly kind: GarminErrorKind;
  readonly status: number | null;
  /** Seconds the server asked us to wait, when it said so. */
  readonly retryAfter: number | null;
  constructor(kind: GarminErrorKind, message: string, status: number | null = null, retryAfter: number | null = null) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export interface GarminClientOptions {
  apiKey: string;
  baseUrl: string;
  tokenFile: string;
  /** Minimum milliseconds between requests. */
  pause?: number;
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

interface CachedToken {
  fingerprint: string;
  accessToken: string;
  expiresAt: number;
}

export function jwtExpiry(token: string): number {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) throw new Error("exp");
    return payload.exp * 1000;
  } catch {
    throw new GarminError("schema", "Garmin's token endpoint did not return a valid access token.");
  }
}

export class GarminClient {
  private readonly options: Required<GarminClientOptions>;
  private token: CachedToken | null = null;
  private lastRequest = 0;
  private refreshing: Promise<string> | null = null;

  constructor(options: GarminClientOptions) {
    // Explicitly undefined options must not replace the defaults (that silently broke every request).
    const given = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as GarminClientOptions;
    this.options = {
      pause: 350,
      fetch: (...args) => fetch(...args),
      now: Date.now,
      timeoutMs: 30000,
      ...given,
    };
  }

  get configured() {
    return this.options.apiKey.length > 0;
  }
  get tokenExpiresAt(): number | null {
    return this.cached()?.expiresAt ?? null;
  }
  private get fingerprint() {
    return createHash("sha256").update(`${this.options.baseUrl}\0${this.options.apiKey}`).digest("hex");
  }

  /** A cached token is reused only for the same key and environment. */
  private cached(): CachedToken | null {
    if (this.token?.fingerprint === this.fingerprint) return this.token;
    try {
      const saved = JSON.parse(readFileSync(this.options.tokenFile, "utf8")) as CachedToken;
      if (saved.fingerprint === this.fingerprint && typeof saved.accessToken === "string" && typeof saved.expiresAt === "number") {
        this.token = saved;
        return saved;
      }
    } catch {
      /* No usable cache. */
    }
    return null;
  }

  async accessToken(force = false): Promise<string> {
    if (!this.configured)
      throw new GarminError("not_configured", "Add GARMIN_PERSONAL_API_KEY to .env, then restart Summit.");
    const cached = this.cached();
    if (!force && cached && cached.expiresAt - this.options.now() > REFRESH_WINDOW_MS) return cached.accessToken;
    // Concurrent callers share one token request.
    this.refreshing ??= this.requestToken().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async requestToken(): Promise<string> {
    const response = await this.send(this.options.baseUrl + TOKEN_PATH, {
      method: "POST",
      headers: { Accept: "*/*", Authorization: `ApiKey ${this.options.apiKey}` },
    });
    if (response.status === 401 || response.status === 403)
      throw new GarminError("auth", "Garmin rejected the personal API key. It may be expired, deleted or mistyped. Create a new key in Garmin Connect and update .env.", response.status);
    if (!response.ok) throw this.failure(response);
    const accessToken = (await response.text()).trim();
    const token: CachedToken = { fingerprint: this.fingerprint, accessToken, expiresAt: jwtExpiry(accessToken) };
    this.token = token;
    try {
      const temporary = this.options.tokenFile + ".tmp";
      writeFileSync(temporary, JSON.stringify(token), { mode: 0o600 });
      chmodSync(temporary, 0o600);
      renameSync(temporary, this.options.tokenFile);
    } catch {
      /* The in-memory token still works; the cache is an optimisation. */
    }
    return accessToken;
  }

  private failure(response: Response): GarminError {
    const status = response.status;
    if (status === 429) {
      const header = Number(response.headers.get("retry-after"));
      return new GarminError("rate_limit", "Garmin's rate limit was reached.", status, Number.isFinite(header) && header > 0 ? header : null);
    }
    if (status === 400) return new GarminError("bad_request", "Garmin rejected the request parameters.", status);
    if (status === 403) return new GarminError("forbidden", "Garmin denied access to this resource.", status);
    if (status === 404) return new GarminError("not_found", "Garmin has no such resource.", status);
    return new GarminError("upstream", `Garmin returned an error (HTTP ${status}).`, status);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    const wait = this.lastRequest + this.options.pause - this.options.now();
    if (wait > 0) await sleep(wait);
    this.lastRequest = this.options.now();
    try {
      return await this.options.fetch(url, { ...init, signal: AbortSignal.timeout(this.options.timeoutMs) });
    } catch (error) {
      // The cause goes to the server console only; it never contains the key or token.
      const cause = error instanceof Error ? `${error.name}: ${error.message}${(error as { cause?: { code?: string } }).cause?.code ? ` (${(error as { cause?: { code?: string } }).cause!.code})` : ""}` : String(error);
      console.warn(`[garmin] request failed before a response: ${cause}`);
      throw new GarminError("network", error instanceof Error && error.name === "TimeoutError" ? "Garmin did not answer in time. Saved data has been kept; sync again to continue." : "Garmin could not be reached. Check the internet connection.");
    }
  }

  /** Authenticated GET with one token refresh on 401 and two retries on transient failures. */
  private async request(path: string, params: Record<string, string | number | boolean> | undefined, accept: string): Promise<Response> {
    const url = new URL(this.options.baseUrl + path);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, String(value));
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(false);
      let response: Response;
      try {
        response = await this.send(url.href, { headers: { Accept: accept, Authorization: `Bearer ${token}` } });
      } catch (error) {
        if (attempt < 2) {
          await sleep(1000 * (attempt + 1));
          continue;
        }
        throw error;
      }
      if (response.status === 401) {
        if (refreshed)
          throw new GarminError("auth", "Garmin no longer accepts the personal API key. Create a new key in Garmin Connect and update .env.", 401);
        refreshed = true;
        await this.accessToken(true);
        continue;
      }
      if (response.status >= 500 && attempt < 2) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      if (!response.ok) throw this.failure(response);
      return response;
    }
  }

  /** GET JSON. Returns null for an empty body or 204 (Garmin's "no data for this date"). */
  async get<T = unknown>(path: string, params?: Record<string, string | number | boolean>): Promise<T | null> {
    const response = await this.request(path, params, "application/json");
    const text = response.status === 204 ? "" : await response.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GarminError("schema", "Garmin returned a response Summit could not read.");
    }
  }

  /** Original activity file, as the ZIP archive Garmin serves. */
  async download(activityId: string): Promise<Uint8Array> {
    if (!/^[1-9]\d*$/.test(activityId)) throw new GarminError("bad_request", "Invalid activity ID.");
    const response = await this.request(`/download-service/files/activity/${activityId}`, undefined, "application/zip, application/x-zip-compressed, application/octet-stream");
    return new Uint8Array(await response.arrayBuffer());
  }
}
