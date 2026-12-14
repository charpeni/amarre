import { closeSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openCollectionDatabase } from "./collection-db.js";
import { exportCollection, importCollection } from "./collection-transfer.js";
import { AppError, dataDirectory } from "./core.js";

export function collectionCommand(command: "export" | "import", args: string[]) {
  const usage = "Usage: amarre " + command + " FILE.json";
  if (args.length === 1 && ["-h", "--help"].includes(args[0])) {
    console.log(usage);
    return;
  }
  if (args.length !== 1 || !args[0]) throw new AppError(usage);
  const path = args[0];
  if (command === "export") {
    const db = new DatabaseSync(join(dataDirectory, "collection.sqlite3"), { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=8000");
      const archive = exportCollection(db);
      const data = JSON.stringify(archive);
      // A mistyped path must never replace an existing backup or the database.
      const fd = openSync(path, "wx", 0o600);
      try {
        try {
          writeFileSync(fd, data);
        } finally {
          closeSync(fd);
        }
      } catch (error) {
        unlinkSync(path);
        throw error;
      }
      console.log("Exported " + archive.entries.length + " entries to " + path);
    } finally {
      db.close();
    }
    return;
  }
  const data = readFileSync(path, "utf8");
  let archive: unknown;
  try {
    archive = JSON.parse(data);
  } catch {
    throw new AppError("Choose a valid Amarre collection JSON file.");
  }
  const db = openCollectionDatabase(dataDirectory);
  try {
    const { imported, skipped, paused } = importCollection(db, archive);
    if (paused)
      console.log(
        "Paused " +
          paused +
          (paused === 1 ? " unfinished entry." : " unfinished entries.") +
          " Reprocess in the Field Guide to continue.",
      );
    console.log(
      "Imported " + imported + " entries. Skipped " + skipped + " already in this collection.",
    );
  } finally {
    db.close();
  }
}
