// Starts Summit's local API server and the Vite dev server together.
//
// The API server is supervised here instead of with `node --watch`: --watch keeps
// running after the server crashes ("waiting for file changes"), so Vite stayed up
// while nothing listened on the API port and every /api request was refused. Now a
// crash is reported and the server restarts after a short delay, and code changes
// under server/ and src/ restart it too. Stopping this script stops both.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = (args) => spawn(process.execPath, args, { cwd: root, stdio: "inherit", windowsHide: true });

let stopping = false;
let api = null;
let restarting = false;
let failures = 0;
let restartTimer = null;

function startApi() {
  restarting = false;
  const started = Date.now();
  api = run(["server/main.ts"]);
  api.on("exit", (code, signal) => {
    api = null;
    if (stopping) return;
    if (restarting) return startApi();
    // A crash within a few seconds of start is counted; a long-running server that dies resets the count.
    failures = Date.now() - started < 10000 ? failures + 1 : 1;
    const delay = Math.min(10000, 1000 * 2 ** (failures - 1));
    console.error(`\n[dev] The API server stopped (${signal ?? `exit code ${code}`}). Restarting in ${delay / 1000} s. The reason is in the output above.\n`);
    restartTimer = setTimeout(startApi, delay);
  });
}
function restartApi() {
  if (stopping) return;
  clearTimeout(restartTimer);
  if (!api) return startApi();
  restarting = true;
  api.kill();
}

// Restart the API server when server code or the shared analysis code changes.
let debounce = null;
for (const dir of ["server", "src"]) {
  try {
    watch(new URL(`../${dir}/`, import.meta.url), { recursive: true }, (_event, file) => {
      if (!file || !/\.ts$/.test(file) || /\.test\.ts$/.test(file)) return;
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        console.log(`[dev] ${dir}/${file} changed: restarting the API server.`);
        restartApi();
      }, 300);
    });
  } catch {
    console.warn(`[dev] Cannot watch ${dir}/ for changes; restart npm run dev after editing server code.`);
  }
}

startApi();
const vite = run(["node_modules/vite/bin/vite.js"]);

const stop = (code) => {
  if (stopping) return;
  stopping = true;
  clearTimeout(restartTimer);
  api?.kill();
  vite.kill();
  process.exitCode = code ?? 0;
};
vite.on("error", () => stop(1));
vite.on("exit", (code) => stop(code ?? 0));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
