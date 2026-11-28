/**
 * Runs post-processing in a worker thread with its own database connection, so
 * the API keeps answering while the start-up analysis runs (SQLite WAL allows
 * one writer and many readers; the busy timeout covers the rest).
 */
import { parentPort, workerData } from "node:worker_threads";
import { openDatabase, Store } from "../db.ts";
import { runPostProcessing } from "./pipeline.ts";

const { dbFile, timezone } = workerData as { dbFile: string; timezone: string };
const store = new Store(openDatabase(dbFile));
try {
  parentPort?.postMessage({ ok: true, result: runPostProcessing(store, { timezone }) });
} catch (error) {
  parentPort?.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
} finally {
  store.db.close();
}
