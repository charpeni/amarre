import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./access.js";
import { AppError, object, type JsonObject } from "./core.js";
import { identify } from "./reader.js";
import { fields, type Row } from "./sync.js";

const format = "amarre-collection";

export const webImportLimit = 32 * 1024 * 1024;

const paused = "This post had unfinished processing when exported. Reprocess it to continue.";

export function exportCollection(db: DatabaseSync) {
  // A single SELECT sees one consistent snapshot, including any in-flight entries.
  const rows = db
    .prepare("SELECT id,url,created,state,supplied,error,result FROM entries ORDER BY created,id")
    .all() as unknown as Row[];
  return {
    format,
    version: 1,
    entries: rows.map(({ id, url, created, state, supplied, error, result }) => ({
      id,
      url,
      created,
      supplied,
      error,
      state: state === "Ready" || state === "Needs attention" ? state : "Pending",
      result: JSON.parse(result),
    })),
  };
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// Older notes can omit fields or edit history. Check the stored shape rather
// than imposing today's editor limits on text already present in a collection.
function validResult(result: unknown): result is JsonObject {
  if (!object(result)) return false;
  for (const [key, value] of Object.entries(result)) {
    switch (key) {
      case "title":
      case "summary":
      case "question":
      case "author":
      case "method":
        if (typeof value !== "string") return false;
        break;
      case "topics":
      case "takeaways":
      case "warnings":
        if (!stringList(value)) return false;
        break;
      case "_edited":
        if (!stringList(value) || !value.every((name) => fields.some((f) => f === name)))
          return false;
        break;
      case "evidence":
        if (
          !Array.isArray(value) ||
          !value.every(
            (item) =>
              object(item) &&
              typeof item.kind === "string" &&
              typeof item.text === "string" &&
              (item.attachmentId === undefined || typeof item.attachmentId === "string") &&
              (item.partial === undefined || typeof item.partial === "boolean") &&
              Object.keys(item).every((name) =>
                ["kind", "text", "attachmentId", "partial"].includes(name),
              ),
          )
        )
          return false;
        break;
      default:
        return false;
    }
  }
  return true;
}

export function importCollection(db: DatabaseSync, archive: unknown) {
  if (!object(archive) || archive.format !== format)
    throw new AppError("Choose an Amarre collection JSON file.");
  if (archive.version !== 1) throw new AppError("This collection format version is unsupported.");
  if (!Array.isArray(archive.entries)) throw new AppError("The collection is missing its entries.");
  const entries: unknown[] = archive.entries;
  return transaction(db, () => {
    const byId = db.prepare("SELECT identity FROM entries WHERE id=?");
    // A vault file can still point at an entry in Trash. Do not reassign
    // that ID to an unrelated post when importing an archive.
    const inTrash = db.prepare(
      "SELECT json_extract(item,'$.identity') AS identity FROM trash WHERE json_extract(item,'$.id')=? LIMIT 1",
    );
    const insert = db.prepare(
      "INSERT INTO entries(id,identity,url,source,created,state,result,supplied,error) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(identity) DO NOTHING",
    );
    let imported = 0,
      pausedCount = 0;
    for (const [index, item] of entries.entries()) {
      if (
        !object(item) ||
        typeof item.id !== "string" ||
        !/^[a-f\d]{32}$/.test(item.id) ||
        !Number.isSafeInteger(item.created) ||
        item.created < 0 ||
        item.created > 8640000000000000 ||
        typeof item.supplied !== "string" ||
        item.supplied.length > 30000 ||
        typeof item.error !== "string" ||
        !["Ready", "Needs attention", "Pending"].includes(item.state) ||
        !validResult(item.result) ||
        (item.state === "Ready" && typeof item.result.title !== "string")
      ) {
        throw new AppError("Invalid data in collection entry " + (index + 1) + ".");
      }
      const post = identify(item.url);
      const existing = byId.get(item.id);
      const linked = existing ?? inTrash.get(item.id);
      if (linked && linked.identity !== post.identity)
        throw new AppError(
          "Entry " +
            (index + 1) +
            " uses an existing ID for a different post. Nothing was imported.",
          409,
        );
      if (existing) continue;
      // Never start a provider request on someone else's behalf during import.
      let { state, error } = item;
      if (state === "Pending") {
        state = typeof item.result.title === "string" ? "Ready" : "Needs attention";
        error = paused;
      }
      const added = Number(
        insert.run(
          item.id,
          post.identity,
          post.url,
          post.source === "share" ? "Instagram" : post.source,
          item.created,
          state,
          JSON.stringify(item.result),
          item.supplied,
          error,
        ).changes,
      );
      imported += added;
      if (item.state === "Pending") pausedCount += added;
    }
    return {
      imported,
      skipped: entries.length - imported,
      ...(pausedCount ? { paused: pausedCount } : {}),
    };
  });
}
