// Sets the login password used when Summit is opened from other devices (Tailscale).
// Only a scrypt hash is stored, as SUMMIT_PASSWORD_HASH in .env. Restart Summit afterwards.
//   npm run set-password                      asks for the password (hidden)
//   npm run set-password -- --host NAME       also adds NAME to SUMMIT_ALLOWED_HOSTS
import { existsSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hashPassword } from "../server/auth.ts";

const envFile = fileURLToPath(new URL("../.env", import.meta.url));
const example = fileURLToPath(new URL("../.env.example", import.meta.url));
const hostIndex = process.argv.indexOf("--host");
const host = hostIndex > 0 ? process.argv[hostIndex + 1]?.trim().toLowerCase() : "";

function ask(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    let value = "";
    if (!stdin.isTTY) {
      // Piped input (scripts): read one line.
      stdin.setEncoding("utf8");
      stdin.once("data", (d) => resolve(String(d).split(/\r?\n/)[0]));
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch) => {
      if (ch === "\u0003") process.exit(130);
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.off("data", onData);
        process.stdout.write("\n");
        resolve(value);
      } else if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
      else value += ch;
    };
    stdin.on("data", onData);
  });
}

const password = await ask("New Summit password (at least 10 characters): ");
if (password.length < 10) {
  console.error("Too short: use at least 10 characters.");
  process.exit(1);
}
if (process.stdin.isTTY && (await ask("Repeat it: ")) !== password) {
  console.error("The passwords do not match.");
  process.exit(1);
}
if (!existsSync(envFile)) copyFileSync(example, envFile);
let env = readFileSync(envFile, "utf8");
const set = (key, value) => {
  const line = `${key}=${value}`;
  env = new RegExp(`^${key}=.*$`, "m").test(env) ? env.replace(new RegExp(`^${key}=.*$`, "m"), line) : `${env.replace(/\s*$/, "")}\n${line}\n`;
};
set("SUMMIT_PASSWORD_HASH", hashPassword(password));
if (host) {
  const current = (env.match(/^SUMMIT_ALLOWED_HOSTS=(.*)$/m)?.[1] ?? "").split(",").map((h) => h.trim()).filter(Boolean);
  set("SUMMIT_ALLOWED_HOSTS", [...new Set([...current, host])].join(","));
}
writeFileSync(envFile, env, { mode: 0o600 });
console.log(`Password saved (hashed) in .env${host ? `; ${host} allowed` : ""}. Restart Summit to apply it; existing logins are signed out.`);
