import { createServer } from "node:http";
import { Worker } from "node:worker_threads";
import { createSummit } from "./app.ts";
import { loadEnvFiles, readConfig } from "./config.ts";

loadEnvFiles();
const config = readConfig();
// Post-processing takes a few seconds; it runs after the port is open so the app never sees a refused connection.
const summit = createSummit(config, { analyseOnStart: false });
const server = createServer((req, res) => void summit.handle(req, res));

server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${config.port} is already in use. Stop the other Summit server or set SUMMIT_PORT.` : "Summit's server could not start.");
  process.exit(1);
});
// Loopback only: Summit holds personal health data and is not a multi-user service.
server.listen(config.port, "127.0.0.1", () => {
  const counts = summit.store.counts();
  console.log(`Summit server ready on http://127.0.0.1:${config.port}`);
  summit.warmStatic();
  console.log(`  data: ${config.dataDir} (${counts.activities} activities, ${counts.days} days)`);
  console.log(`  Garmin key: ${config.garminApiKey ? "configured" : "missing"} · Hevy key: ${config.hevyApiKey ? "configured" : "missing"} · AI coach: ${config.anthropicApiKey ? "configured" : "rule-based only"}`);
  // Bring stored analyses up to date in a worker thread; meanwhile the previous results are served.
  const started = Date.now();
  const worker = new Worker(new URL("./analysis/worker.ts", import.meta.url), { workerData: { dbFile: config.dbFile, timezone: summit.garmin.timezone } });
  worker.on("message", (m: { ok: boolean; result?: { analysed: number }; error?: string }) =>
    console.log(m.ok ? `[analysis] start-up analysis done in ${Date.now() - started} ms (${m.result!.analysed} runs updated)` : `[analysis] start-up analysis failed: ${m.error}`));
  worker.on("error", (error) => {
    console.warn("[analysis] start-up worker failed, analysing in the main thread:", error.message);
    summit.analyse();
  });
});

// First check shortly after start, then every half hour at an off-the-hour minute.
const first = setTimeout(summit.autoSync, 4000);
const timer = setInterval(summit.autoSync, 30 * 60 * 1000 + Math.floor(Math.random() * 120000));
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    clearTimeout(first);
    clearInterval(timer);
    server.close(() => {
      summit.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  });
