import { DatabaseSync } from "node:sqlite";
import type { Evidence } from "@amarre/contracts";
import { openCollectionDatabase } from "./collection-db.js";
import { setTimeout as wait } from "node:timers/promises";
import { AppError, identifier, logFailure, type JsonObject } from "./core.js";
import { Access, transaction } from "./access.js";
import { identify } from "./reader.js";
import {
  clearedSourceWarning,
  edited,
  document,
  fingerprint,
  merge,
  reconcile,
  setSourceText,
  validate,
  type Row,
} from "./sync.js";

export type Stage = (label: string) => Promise<void>;

type Process = (
  url: string,
  supplied: string,
  stage: Stage,
  savedEvidence: Evidence[],
) => Promise<JsonObject>;

export class Collection {
  readonly db: DatabaseSync;
  readonly access: Access;
  readonly instance = identifier();
  databaseOk = true;
  private active = false;
  private stopped = false;
  private timer?: NodeJS.Timeout;

  constructor(
    directory: string,
    private processEntry: Process,
    private ready: () => boolean,
  ) {
    const db = (this.db = openCollectionDatabase(directory));
    this.access = new Access(db, directory);
    db.exec(
      "UPDATE entries SET state='Queued' WHERE state NOT IN ('Ready','Needs attention','Queued')",
    );
    // After startup the HTTP server and inbox worker wait asynchronously for locks.
    db.exec("PRAGMA busy_timeout=0");
  }

  private rows(sql: string, ...params: string[]) {
    return this.db.prepare(sql).all(...params) as unknown as Row[];
  }

  private row(sql: string, id?: string) {
    return this.db.prepare(sql).get(...(id === undefined ? [] : [id])) as unknown as
      | Row
      | undefined;
  }

  capture(input: unknown, batch?: unknown) {
    if (batch !== undefined && (typeof batch !== "string" || !/^[0-9a-f]{32}$/.test(batch)))
      throw new AppError("Invalid import batch.");
    const shared = Array.isArray(input)
      ? input.filter((v) => typeof v === "string").join(" ")
      : input;
    if (typeof shared !== "string" || shared.length > 12000)
      throw new AppError("Share an Instagram or X post link.");
    for (const raw of shared.match(/https?:\/\/[^\s<>|"]+/g) ?? []) {
      let post;
      try {
        post = identify(raw.replace(/[.,);\]]+$/, ""));
      } catch {
        continue;
      }
      const { source, identity, url } = post;
      const captured = transaction(this.db, () => {
        const inserted = this.db
          .prepare(
            "INSERT OR IGNORE INTO entries(id,identity,url,source,created,state,import_batch) VALUES(?,?,?,?,?,'Queued',?)",
          )
          .run(
            identifier(),
            identity,
            url,
            source === "share" ? "Instagram" : source,
            Date.now(),
            batch ?? null,
          );
        const row = this.row("SELECT id,state FROM entries WHERE identity=?", identity)!;
        return {
          id: row.id,
          state: row.state,
          message: inserted.changes ? "Saved to Amarre" : "Already in Amarre",
        };
      });
      this.wake();
      return captured;
    }
    throw new AppError("The share did not contain an Instagram post, Reel, or X status link.");
  }

  // Only send the matching passages. A query can match a title and a transcript,
  // or two different attachments, so keep at least one hit for each word.
  searchEvidence(query: unknown) {
    if (typeof query !== "string" || query.length > 512)
      throw new AppError("Use a search of up to 512 characters.");
    const fold = (text: string) =>
      text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'");
    const phrase = fold(query.trim().replace(/\s+/g, " "));
    if (!phrase) return [];
    const terms = [...new Set([phrase, ...phrase.split(" ")])];
    if (terms.length > 33) throw new AppError("Use at most 32 search words.");
    const hits: { id: string; evidence: Evidence[] }[] = [];
    for (const row of this.db
      .prepare("SELECT id, json_extract(result,'$.evidence') AS evidence FROM entries")
      .iterate()) {
      if (!row.evidence) continue;
      const remaining = new Set(terms);
      const evidence: Evidence[] = [];
      for (const { kind, text } of JSON.parse(String(row.evidence)) as Evidence[]) {
        const plain = text.replace(/\s+/g, " ");
        const lower = fold(plain);
        for (const word of remaining) {
          const start = lower.indexOf(word);
          if (start < 0) continue;
          const from = Math.max(0, start - 52);
          const excerpt = plain.slice(from, start + word.length + 96);
          evidence.push({
            kind,
            text: (from ? "…" : "") + excerpt + (from + excerpt.length < plain.length ? "…" : ""),
          });
          const matched = fold(excerpt);
          for (const term of remaining) if (matched.includes(term)) remaining.delete(term);
        }
        if (!remaining.size) break;
      }
      if (evidence.length) hits.push({ id: String(row.id), evidence });
    }
    return hits;
  }

  trashList() {
    return this.db
      .prepare(`SELECT id, removed, json_extract(item,'$.url') AS url,
      json_extract(item,'$.state') AS state,
      json_extract(json_extract(item,'$.result'),'$.title') AS title
      FROM trash ORDER BY removed DESC`)
      .all();
  }

  moveToTrash({ id, batch, revision, sourceRevision, state }: JsonObject) {
    return transaction(this.db, () => {
      const individual = typeof id === "string";
      if (!individual && (typeof batch !== "string" || !/^[0-9a-f]{32}$/.test(batch)))
        throw new AppError("Choose a post or import.");
      const rows = individual
        ? this.rows("SELECT * FROM entries WHERE id=?", id)
        : this.rows("SELECT * FROM entries WHERE import_batch=?", batch);
      if (!rows.length) throw new AppError("This save is no longer available.", 409);
      const move = this.db.prepare("INSERT INTO trash(id,removed,item) VALUES(?,?,?)");
      const remove = this.db.prepare("DELETE FROM entries WHERE id=?");
      const removed = Date.now();
      const undo: { id: string; removed: number }[] = [];
      for (const row of rows) {
        if (!["Ready", "Needs attention", "Queued"].includes(row.state)) {
          if (individual) throw new AppError("Wait for this post to finish processing.", 409);
          continue;
        }
        if (
          individual &&
          (row.state !== state ||
            fingerprint(row.supplied) !== sourceRevision ||
            (row.state === "Ready" && document(row).revision !== revision))
        )
          throw new AppError("This entry changed. Reopen it before moving it to Trash.", 409);
        const trashId = identifier();
        move.run(trashId, removed, JSON.stringify(row));
        remove.run(row.id);
        undo.push({ id: trashId, removed });
      }
      return {
        count: undo.length,
        processing: rows.length - undo.length,
        undo: individual ? undo[0] : undefined,
      };
    });
  }

  changeTrash({ id, removed, action }: JsonObject) {
    if (
      typeof id !== "string" ||
      !Number.isSafeInteger(removed) ||
      (action !== "restore" && action !== "delete")
    )
      throw new AppError("Choose an item in Trash.");
    const restored = transaction(this.db, () => {
      const saved = this.db
        .prepare("SELECT item FROM trash WHERE id=? AND removed=?")
        .get(id, removed);
      if (!saved) throw new AppError("Trash changed. Reopen it and try again.", 409);
      const row: Row = JSON.parse(String(saved.item));
      if (action === "restore") {
        const inserted = this.db
          .prepare(`INSERT OR IGNORE INTO entries
          (id,identity,url,source,created,state,result,supplied,error,replace_revision,import_batch)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
          .run(
            row.id,
            row.identity,
            row.url,
            row.source,
            row.created,
            row.state,
            row.result,
            row.supplied,
            row.error,
            row.replace_revision,
            row.import_batch ?? null,
          );
        if (!inserted.changes)
          throw new AppError(
            "That post or ID is already in your collection. Both copies have been kept.",
            409,
          );
      }
      this.db.prepare("DELETE FROM trash WHERE id=?").run(id);
      return action === "restore" && row.state === "Queued";
    });
    if (restored) this.wake();
    return { id };
  }

  snapshot(since: string | null, delta: boolean, brief = false, entryId?: string) {
    return transaction(
      this.db,
      () => {
        const { first, last } = this.db
          .prepare("SELECT min(seq) AS first,max(seq) AS last FROM field_changes")
          .get()!;
        const version = this.instance + "-" + (last ?? 0);
        if (since === version) return { version };
        const match = since?.match(/^([\da-f]{32})-(\d{1,19})$/);
        const seq = Number(match?.[2]);
        const incremental =
          delta &&
          match?.[1] === this.instance &&
          first != null &&
          seq >= Number(first) - 1 &&
          seq < Number(last);
        const ids = incremental
          ? this.db
              .prepare("SELECT DISTINCT entry_id FROM field_changes WHERE seq>?")
              .all(seq)
              .map((r) => String(r.entry_id))
          : [];
        const rows = entryId
          ? this.rows("SELECT * FROM entries WHERE id=?", entryId)
          : incremental
            ? this.rows(
                "SELECT * FROM entries WHERE id IN (" + ids.map(() => "?").join(",") + ")",
                ...ids,
              )
            : this.rows("SELECT * FROM entries ORDER BY created DESC");
        const entries = rows.map((row) => {
          const { id, url, source, created, state, error, supplied } = row;
          const result = JSON.parse(row.result);
          delete result._edited;
          if (brief) delete result.evidence;
          if (state === "Ready") result.revision = document(row, result).revision;
          return {
            ...result,
            id,
            url,
            source,
            created,
            state,
            error,
            ...(brief ? { brief: true, batch: row.import_batch ?? undefined } : { supplied }),
            sourceRevision: fingerprint(supplied),
            // Lets the editor offer an explicit acknowledgement without matching warning text.
            sourceCleared:
              Array.isArray(result.warnings) && result.warnings.includes(clearedSourceWarning),
          };
        });
        return incremental
          ? {
              version,
              updated: entries,
              removed: ids.filter((id) => !rows.some((r) => r.id === id)).sort(),
            }
          : { version, entries };
      },
      "DEFERRED",
    );
  }

  documents() {
    return this.rows("SELECT * FROM entries WHERE state='Ready' ORDER BY created").map((r) =>
      document(r),
    );
  }

  update(data: JsonObject) {
    if (typeof data.id !== "string") throw new AppError("Choose a linked entry.");
    return transaction(this.db, () => {
      const result = reconcile(this.row("SELECT * FROM entries WHERE id=?", data.id), data);
      if (result.changed)
        this.db
          .prepare("UPDATE entries SET result=? WHERE id=?")
          .run(JSON.stringify(result.result), data.id);
      return result.document;
    });
  }

  topics(id: unknown, topics: unknown) {
    validate("topics", topics);
    transaction(this.db, () => {
      const row = this.row("SELECT * FROM entries WHERE state='Ready' AND id=?", String(id));
      if (!row) throw new AppError("Wait until the entry is ready.");
      const result = JSON.parse(row.result);
      result._edited = [...new Set([...edited(result), "topics"])].sort();
      result.topics = [
        ...new Map((topics as string[]).map((t) => [t.trim().toLowerCase(), t.trim()])).values(),
      ];
      this.db.prepare("UPDATE entries SET result=? WHERE id=?").run(JSON.stringify(result), row.id);
    });
  }

  retry({ id, text, sourceRevision, replaceRevision }: JsonObject) {
    if (text !== undefined && (typeof text !== "string" || text.length > 30000))
      throw new AppError("Source text must be under 30,000 characters.");
    transaction(this.db, () => {
      const row = this.row(
        "SELECT * FROM entries WHERE id=? AND state IN ('Ready','Needs attention')",
        String(id),
      );
      if (!row) throw new AppError("This entry is already processing or no longer exists.", 409);
      const supplied =
        text === undefined || sourceRevision === fingerprint(text) ? row.supplied : text;
      if (supplied !== row.supplied && sourceRevision !== fingerprint(row.supplied))
        throw new AppError(
          "The saved source text changed or this form is out of date. Copy your draft and reopen the entry to compare.",
          409,
        );
      const result = JSON.parse(row.result);
      if (
        replaceRevision !== undefined &&
        (row.state !== "Ready" || replaceRevision !== document(row, result).revision)
      )
        throw new AppError("This note changed. Reopen it before replacing its fields.", 409);
      if (Object.keys(result).length) {
        result._edited = edited(result);
        setSourceText(result, supplied);
        if (row.supplied.trim() && !supplied.trim())
          result.warnings = [...new Set([...(result.warnings ?? []), clearedSourceWarning])];
      }
      this.db
        .prepare(
          "UPDATE entries SET state='Queued',supplied=?,result=?,replace_revision=?,error='' WHERE id=?",
        )
        .run(
          supplied,
          JSON.stringify(result),
          typeof replaceRevision === "string" ? replaceRevision : null,
          row.id,
        );
    });
    this.wake();
  }

  private finish(row: Row, incoming: JsonObject) {
    transaction(this.db, () => {
      let { url = row.url, ...entry } = incoming;
      let { identity } = identify(url);
      const existing = this.rows(
        "SELECT * FROM entries WHERE identity=? AND id!=?",
        identity,
        row.id,
      )[0];
      const old = JSON.parse(row.result);
      let result = merge(old, entry, {
        replaceCard: row.replace_revision === document(row, old).revision,
      });
      let { id, supplied } = row;
      let state = "Ready";
      if (existing) {
        const combined = [...new Set([existing.supplied, supplied].filter(Boolean))].join("\n\n");
        if (edited(old).length || combined.length > 30000) {
          identity = row.identity;
          url = row.url;
        } else {
          id = existing.id;
          supplied = combined;
          if (existing.state === "Queued") state = "Queued";
          const saved = JSON.parse(existing.result);
          if (Object.keys(saved).length) result = merge(saved, result, { duplicate: true });
          this.db.prepare("DELETE FROM entries WHERE id=?").run(row.id);
        }
      }
      setSourceText(result, supplied);
      this.db
        .prepare(
          "UPDATE entries SET state=?,result=?,supplied=?,url=?,identity=?,error='',replace_revision=? WHERE id=?",
        )
        .run(
          state,
          JSON.stringify(result),
          supplied,
          url,
          identity,
          state === "Queued" ? existing!.replace_revision : null,
          id,
        );
    });
  }

  private async persist<T>(op: () => T) {
    for (;;) {
      try {
        const value = op();
        this.databaseOk = true;
        return value;
      } catch (e) {
        if (
          !(e instanceof Error) ||
          !("code" in e) ||
          !String(e.code).includes("SQLITE") ||
          this.stopped
        )
          throw e;
        if (this.databaseOk) logFailure("Inbox storage unavailable. Retrying", e);
        this.databaseOk = false;
        await wait(2000);
      }
    }
  }

  wake() {
    if (this.active || this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.work(), 0);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private async work() {
    this.active = true;
    try {
      while (!this.stopped && this.ready()) {
        const row = await this.persist(() =>
          transaction(this.db, () => {
            const r = this.row(
              "SELECT * FROM entries WHERE state='Queued' ORDER BY created LIMIT 1",
            );
            if (r) this.db.prepare("UPDATE entries SET state='Reading post' WHERE id=?").run(r.id);
            return r;
          }),
        );
        if (!row) break;
        try {
          const entry = await this.processEntry(
            row.url,
            row.supplied,
            async (label) => {
              await this.persist(() =>
                this.db.prepare("UPDATE entries SET state=? WHERE id=?").run(label, row.id),
              );
            },
            JSON.parse(row.result).evidence ?? [],
          );
          await this.persist(() => this.finish(row, entry));
        } catch (e) {
          logFailure("Process inbox entry", e);
          const error =
            e instanceof AppError
              ? e.message
              : "Could not read this post. Retry the entry or check the service log.";
          const old = JSON.parse(row.result);
          const ready = Object.keys(old).length > 0;
          if (ready) old.warnings = [...new Set([...(old.warnings ?? []), error])];
          await this.persist(() =>
            this.db
              .prepare(
                "UPDATE entries SET state=?,error=?,result=?,replace_revision=NULL WHERE id=?",
              )
              .run(ready ? "Ready" : "Needs attention", error, JSON.stringify(old), row.id),
          );
        }
      }
    } catch (e) {
      this.databaseOk = false;
      logFailure("Could not process inbox. Retrying", e);
    } finally {
      this.active = false;
      if (!this.stopped)
        this.timer = setTimeout(() => void this.work(), this.databaseOk ? 10000 : 2000);
    }
  }
}
