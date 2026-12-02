import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { AppError, equal, hash, identifier, privateFile } from "./core.js";

export class StorageBusy extends AppError {
  constructor() {
    super("The collection is busy. Try again in a moment.", 503);
  }
}

// Retry a synchronous query or an atomic transaction, never an HTTP or provider call.
export async function requestDb<T>(action: () => T): Promise<T> {
  const deadline = performance.now() + 8000;
  let delay = 25;
  for (;;) {
    try {
      return action();
    } catch (e) {
      if (
        !(
          e instanceof Error &&
          "code" in e &&
          e.code === "ERR_SQLITE_ERROR" &&
          "errcode" in e &&
          [5, 6].includes(Number(e.errcode) & 255)
        )
      )
        throw e;
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new StorageBusy();
      await wait(Math.min(delay, remaining));
      delay = Math.min(delay * 2, 250);
    }
  }
}

export function transaction<T>(
  db: DatabaseSync,
  action: () => T,
  mode: "DEFERRED" | "IMMEDIATE" | "EXCLUSIVE" = "IMMEDIATE",
): T {
  db.exec("BEGIN " + mode);
  try {
    const result = action();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
}

const digest = (s: string) => hash(s).toString("hex");
const now = () => Math.floor(Date.now() / 1000);
const token = () => randomBytes(32).toString("base64url");

function secret(name: string) {
  return name === "pair" ? randomBytes(6).toString("hex") : randomBytes(28).toString("base64url");
}

export class Access {
  private attempts = new Map<string, number[]>();

  constructor(
    private db: DatabaseSync,
    private directory: string,
  ) {
    transaction(db, () => {
      db.exec(
        "CREATE TABLE IF NOT EXISTS secrets(name TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,created INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS browser_sessions(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL)",
      );
      const columns = db
        .prepare("PRAGMA table_info(browser_sessions)")
        .all()
        .map((r) => r.name);
      for (const [name, type] of [
        ["device", "TEXT"],
        ["id", "TEXT"],
        ["label", "TEXT"],
        ["created", "INTEGER"],
      ])
        if (!columns.includes(name))
          db.exec("ALTER TABLE browser_sessions ADD COLUMN " + name + " " + type);
      db.exec(
        "UPDATE browser_sessions SET id=lower(hex(randomblob(16))),label='Previously paired browser',created=0 WHERE id IS NULL",
      );
      const old = db.prepare("SELECT value FROM secrets WHERE name='owner'").get();
      if (old) {
        db.prepare("INSERT INTO devices VALUES(?,?,?,?)").run(
          "legacy",
          digest(String(old.value)),
          "Devices paired before this update",
          0,
        );
        db.exec("DELETE FROM secrets WHERE name='owner'");
      }
      for (const name of ["pair", "inbox"])
        db.prepare("INSERT OR IGNORE INTO secrets VALUES(?,?)").run(name, secret(name));
    });
  }

  key(name: string) {
    return String(this.db.prepare("SELECT value FROM secrets WHERE name=?").get(name)!.value);
  }

  private writePairingCode(code: string) {
    privateFile(join(this.directory, "pairing_code"), code + "\n");
  }

  syncPairingFile() {
    this.writePairingCode(this.key("pair"));
    rmSync(join(this.directory, "Pair this device.txt"), { force: true });
  }

  rotate(name: unknown) {
    if (name !== "pair" && name !== "inbox")
      throw new AppError("Choose the pairing code or the inbox address.");
    transaction(
      this.db,
      () => {
        const value = secret(name);
        this.db.prepare("UPDATE secrets SET value=? WHERE name=?").run(value, name);
        if (name === "pair") this.writePairingCode(value);
      },
      name === "pair" ? "EXCLUSIVE" : "IMMEDIATE",
    );
  }

  pair(code: unknown, ip: string) {
    const recent = (this.attempts.get(ip) ?? []).filter((t) => t > Date.now() - 120000);
    if (recent.length >= 8) return false;
    if (!equal(code, this.key("pair"))) {
      this.attempts.set(ip, [...recent, Date.now()]);
      return false;
    }
    this.attempts.delete(ip);
    return true;
  }

  issue(label: unknown) {
    if (typeof label !== "string" || label.length > 120)
      throw new AppError("Use a device name of up to 120 characters.");
    const value = token();
    this.db
      .prepare("INSERT INTO devices VALUES(?,?,?,?)")
      .run(identifier(), digest(value), label.trim() || "Paired integration", now());
    return value;
  }

  bearer(value: string) {
    return (
      value.length > 0 &&
      value.length <= 128 &&
      !!this.db.prepare("SELECT id FROM devices WHERE digest=?").get(digest(value))
    );
  }

  browser(value: string, direct = false) {
    if (!value || value.length > 128) return false;
    const row = this.db
      .prepare("SELECT device FROM browser_sessions WHERE digest=? AND expires>?")
      .get(digest(value), now());
    return !!row && (!direct || row.device === null);
  }

  session(label: string, bearer?: string) {
    return transaction(this.db, () => {
      let device = null;
      if (bearer !== undefined) {
        const row = this.db.prepare("SELECT id FROM devices WHERE digest=?").get(digest(bearer));
        if (!row) throw new AppError("Pair this device first.", 401);
        device = row.id;
      }
      const value = token();
      this.db.prepare("DELETE FROM browser_sessions WHERE expires<=?").run(now());
      this.db
        .prepare(
          "INSERT INTO browser_sessions(digest,expires,device,id,label,created) VALUES(?,?,?,?,?,?)",
        )
        .run(digest(value), now() + 15552000, device, identifier(), label, now());
      return value;
    });
  }

  devices(cookie: string) {
    return this.db
      .prepare(
        "SELECT id,label,created,0 AS current FROM devices UNION ALL SELECT id,label,created,digest=? FROM browser_sessions WHERE device IS NULL AND expires>? ORDER BY created DESC",
      )
      .all(digest(cookie), now());
  }

  forget(cookie: string) {
    this.db.prepare("DELETE FROM browser_sessions WHERE digest=?").run(digest(cookie));
  }

  revoke(id: unknown) {
    if (typeof id !== "string") throw new AppError("Choose a paired device.");
    transaction(this.db, () => {
      this.db.prepare("DELETE FROM browser_sessions WHERE device=? OR id=?").run(id, id);
      this.db.prepare("DELETE FROM devices WHERE id=?").run(id);
    });
  }
}
