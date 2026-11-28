import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Secrets live in .env (git-ignored) or the process environment only. */
export function loadEnvFiles(root = ROOT) {
  for (const name of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(path.join(root, name));
    } catch {
      /* Optional file. */
    }
  }
}

export interface Config {
  root: string;
  dataDir: string;
  dbFile: string;
  fitDir: string;
  port: number;
  garminApiKey: string;
  garminBaseUrl: string;
  hevyApiKey: string;
  hevyBaseUrl: string;
  anthropicApiKey: string;
  coachModel: string;
  timezone: string;
  autoSyncHours: number;
  /** Milliseconds between Garmin requests. */
  requestPause: number;
  /** Host names (e.g. a Tailscale name) other devices may use; requests through them need a login. */
  allowedHosts: string[];
  /** scrypt hash of the login password (`npm run set-password`). */
  passwordHash: string;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = path.resolve(env.SUMMIT_DATA_DIR || path.join(ROOT, ".summit"));
  mkdirSync(path.join(dataDir, "fit"), { recursive: true, mode: 0o700 });
  const hours = Number(env.SUMMIT_AUTO_SYNC_HOURS ?? 6);
  return {
    root: ROOT,
    dataDir,
    dbFile: path.join(dataDir, "summit.db"),
    fitDir: path.join(dataDir, "fit"),
    port: Number(env.SUMMIT_PORT) || 8765,
    garminApiKey: (env.GARMIN_PERSONAL_API_KEY ?? "").trim(),
    garminBaseUrl: (
      env.GARMIN_PERSONAL_API_BASE_URL || "https://personal.connectapi.garmin.com"
    ).replace(/\/+$/, ""),
    hevyApiKey: (env.HEVY_API_KEY ?? "").trim(),
    hevyBaseUrl: (env.HEVY_API_BASE_URL || "https://api.hevyapp.com").replace(
      /\/+$/,
      "",
    ),
    anthropicApiKey: (env.ANTHROPIC_API_KEY ?? "").trim(),
    coachModel: (env.SUMMIT_COACH_MODEL ?? "").trim(),
    timezone: (env.SUMMIT_TIMEZONE ?? "").trim(),
    autoSyncHours: Number.isFinite(hours) && hours >= 0 ? hours : 6,
    requestPause: Number(env.SUMMIT_REQUEST_PAUSE_MS ?? 350) || 0,
    allowedHosts: (env.SUMMIT_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    passwordHash: (env.SUMMIT_PASSWORD_HASH ?? "").trim(),
  };
}

/** Calendar date (YYYY-MM-DD) in an IANA timezone; falls back to the system zone. */
export function todayIn(timezone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || undefined,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA").format(now);
  }
}

/** Local calendar date of a UTC instant in an IANA timezone. */
export function localDate(iso: string, timezone: string): string {
  const instant = new Date(iso);
  return Number.isNaN(instant.getTime()) ? iso.slice(0, 10) : todayIn(timezone, instant);
}

export function shiftDate(date: string, days: number): string {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
