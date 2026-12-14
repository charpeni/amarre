import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { transaction } from "./access.js";

// File imports can open the same database as a running server. Only server
// startup (under its instance lock) may recover interrupted worker jobs.
export function openCollectionDatabase(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const path = join(directory, "collection.sqlite3");
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "PRAGMA busy_timeout=8000; CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,identity TEXT UNIQUE NOT NULL,url TEXT NOT NULL,source TEXT NOT NULL,created INTEGER NOT NULL,state TEXT NOT NULL,result TEXT NOT NULL DEFAULT '{}',supplied TEXT NOT NULL DEFAULT '',error TEXT NOT NULL DEFAULT ''); CREATE TABLE IF NOT EXISTS field_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,entry_id TEXT NOT NULL)",
    );
    transaction(db, () => {
      const columns = db.prepare("PRAGMA table_info(entries)").all();
      for (const name of ["replace_revision", "import_batch"]) {
        if (!columns.some((column) => column.name === name))
          db.exec("ALTER TABLE entries ADD COLUMN " + name + " TEXT");
      }
      // Moving an entry out of the active table uses the same delta and sync
      // semantics as a deleted entry. Old servers cannot restart a trashed job.
      db.exec(
        "CREATE TABLE IF NOT EXISTS trash(id TEXT PRIMARY KEY, removed INTEGER NOT NULL, item TEXT NOT NULL)",
      );
      db.exec("CREATE INDEX IF NOT EXISTS trash_entry_id ON trash(json_extract(item,'$.id'))");
      for (const op of ["insert", "update", "delete"])
        db.exec(
          "CREATE TRIGGER IF NOT EXISTS field_" +
            op +
            " AFTER " +
            op +
            " ON entries BEGIN INSERT INTO field_changes(entry_id) VALUES(" +
            (op === "delete" ? "OLD" : "NEW") +
            ".id); DELETE FROM field_changes WHERE seq<=last_insert_rowid()-256; END",
        );
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
