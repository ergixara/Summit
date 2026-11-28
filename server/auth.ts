/**
 * Access from other devices (phone, PC) through Tailscale.
 *
 * Summit still listens on 127.0.0.1 only. `tailscale serve` forwards HTTPS
 * requests from your own tailnet devices to that local port, so they arrive
 * from loopback with the tailnet host name in the Host header. Those hosts must
 * be listed in SUMMIT_ALLOWED_HOSTS, and every API request through them needs a
 * login with SUMMIT_PASSWORD_HASH (set with `npm run set-password`). Requests to
 * localhost on the machine itself need no login, as before.
 *
 * Sessions are signed cookies (HMAC-SHA256 with a secret kept in the data folder
 * and the password hash), so they survive restarts and are all invalidated by
 * changing the password.
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

const COOKIE = "summit_session";
const SESSION_DAYS = 30;

/** "scrypt$<salt hex>$<hash hex>" for a password. */
export function hashPassword(password: string, salt = randomBytes(16)): string {
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 32).toString("hex")}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export class Auth {
  readonly allowedHosts: Set<string>;
  private readonly passwordHash: string;
  private readonly secret: Buffer;
  private failures: number[] = [];

  constructor(options: { allowedHosts: string[]; passwordHash: string; dataDir: string }) {
    this.allowedHosts = new Set(options.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
    this.passwordHash = options.passwordHash.trim();
    if (this.allowedHosts.size && !this.passwordHash)
      throw new Error("SUMMIT_ALLOWED_HOSTS is set but no password is: run `npm run set-password` first, so Summit is never reachable from other devices without a login.");
    if (this.passwordHash && !this.passwordHash.startsWith("scrypt$")) throw new Error("SUMMIT_PASSWORD_HASH is not a valid hash. Run `npm run set-password`.");
    const file = path.join(options.dataDir, "session-secret");
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
    this.secret = createHmac("sha256", readFileSync(file, "utf8").trim()).update(this.passwordHash).digest();
  }

  /** Remote access is on: allowed host names and a password are configured. */
  get remoteMode(): boolean {
    return this.allowedHosts.size > 0;
  }
  /** True when the request came through one of the allowed remote host names. */
  isRemoteHost(host: string): boolean {
    return this.allowedHosts.has(host.toLowerCase());
  }

  private sign(expires: number) {
    return createHmac("sha256", this.secret).update(String(expires)).digest("hex");
  }
  private token(req: IncomingMessage): string | null {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [name, ...value] = part.trim().split("=");
      if (name === COOKIE) return value.join("=");
    }
    return null;
  }
  authenticated(req: IncomingMessage): boolean {
    const token = this.token(req);
    if (!token) return false;
    const [expires, signature] = token.split(".");
    const when = Number(expires);
    if (!Number.isFinite(when) || when < Date.now() || !signature) return false;
    const expected = Buffer.from(this.sign(when), "hex"), given = Buffer.from(signature, "hex");
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /** Checks a password; at most 10 failed attempts per 15 minutes. Returns a Set-Cookie value on success. */
  login(password: unknown, secure: boolean): { ok: true; cookie: string } | { ok: false; status: 401 | 429 } {
    const now = Date.now();
    this.failures = this.failures.filter((t) => t > now - 15 * 60 * 1000);
    if (this.failures.length >= 10) return { ok: false, status: 429 };
    if (typeof password !== "string" || password.length > 200 || !this.passwordHash || !verifyPassword(password, this.passwordHash)) {
      this.failures.push(now);
      return { ok: false, status: 401 };
    }
    const expires = now + SESSION_DAYS * 86400 * 1000;
    return { ok: true, cookie: `${COOKIE}=${expires}.${this.sign(expires)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}` };
  }
  logoutCookie(secure: boolean): string {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
  }
}
