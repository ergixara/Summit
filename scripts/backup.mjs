// Writes a consistent copy of Summit's database to .summit/backups (works while Summit is running).
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dataDir = path.resolve(process.env.SUMMIT_DATA_DIR || path.join(root, ".summit"));
const folder = path.join(dataDir, "backups");
mkdirSync(folder, { recursive: true });
const file = path.join(folder, "summit-" + new Date().toISOString().replace(/[:.]/g, "-") + ".db");
const db = new DatabaseSync(path.join(dataDir, "summit.db"), { readOnly: true });
db.exec("VACUUM INTO '" + file.replaceAll("'", "''") + "'");
db.close();
console.log("Backup written: " + file + " (" + (statSync(file).size / 1024 / 1024).toFixed(1) + " MB)");
