/**
 * Summit command line. Runs against the same database as the server, so it can
 * be used while the app is open (SQLite handles the concurrent access).
 *
 *   npm run sync                 new and recently changed Garmin data
 *   npm run sync -- full         full history (resumable)
 *   npm run sync -- full 2024-01-01   full history, health data from that date
 *   npm run analyze              re-run post-processing on every stored activity
 */
import { setTimeout as sleep } from "node:timers/promises";
import path from "node:path";
import { loadEnvFiles, readConfig } from "./config.ts";
import { openDatabase, Store } from "./db.ts";
import { GarminClient } from "./garmin/client.ts";
import { GarminSync, renormalize } from "./garmin/sync.ts";
import { runPostProcessing } from "./analysis/pipeline.ts";

loadEnvFiles();
const config = readConfig();
const store = new Store(openDatabase(config.dbFile));
const [command = "sync", mode = "recent", since] = process.argv.slice(2);

if (command === "sync") {
  renormalize(store);
  const client = new GarminClient({ apiKey: config.garminApiKey, baseUrl: config.garminBaseUrl, tokenFile: path.join(config.dataDir, "garmin-token.json"), pause: config.requestPause });
  const sync = new GarminSync({ store, client, fitDir: config.fitDir, timezone: config.timezone });
  if (!client.configured) {
    console.error("GARMIN_PERSONAL_API_KEY is not set in .env.");
    process.exit(1);
  }
  const run = sync.start(mode === "full" ? "full" : "recent", since);
  let last = "";
  while (sync.status().state === "syncing") {
    const { progress, message } = sync.status();
    const line = progress ? `${message} [${progress.phase} ${progress.done}/${progress.total}]` : message;
    if (line !== last) console.log(line);
    last = line;
    await sleep(1000);
  }
  await run;
  const status = sync.status();
  console.log(`\n${status.state === "idle" ? "Done" : "Stopped"}: ${status.message}`);
  if (status.warnings.length) console.log("Notes:", status.warnings.join("; "));
  const counts = store.counts();
  console.log(`Stored: ${counts.activities} activities (${counts.activitiesWithDetail} with recordings), ${counts.days} days, ${counts.firstDate ?? "—"} to ${counts.lastDate ?? "—"}`);
  const processed = runPostProcessing(store, { force: false });
  console.log(`Post-processed ${processed.analysed} activities (${processed.skipped} already up to date).`);
  process.exitCode = status.state === "idle" ? 0 : 1;
} else if (command === "analyze") {
  const processed = runPostProcessing(store, { force: mode === "all" || mode === "full" });
  console.log(`Post-processed ${processed.analysed} activities (${processed.skipped} already up to date). Daily recovery assessed for ${processed.days} days.`);
} else {
  console.error(`Unknown command "${command}". Use sync or analyze.`);
  process.exitCode = 1;
}
store.db.close();
