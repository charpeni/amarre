import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { application } from "#server/server";
import { exportCollection, importCollection } from "#server/collection-transfer";
import { openCollectionDatabase } from "#server/collection-db";

const freshId = "00000000000000000000000000000001";
const ready = {
  id: freshId,
  url: "https://x.com/example/status/100",
  created: 1234,
  state: "Ready",
  supplied: "My pasted source",
  error: "",
  result: {
    title: "My edit",
    _edited: ["title"],
    author: "example",
    method: "Source excerpt",
    summary: "Summary",
    topics: ["Design"],
    question: "What did you learn?",
    takeaways: ["One point"],
    warnings: ["Partial reading"],
    evidence: [
      {
        kind: "Transcript",
        text: "An older line\nA second line",
        attachmentId: "clip",
        partial: true,
      },
      { kind: "Your source text", text: "My pasted source" },
    ],
  },
};
const archive = { format: "amarre-collection", version: 1, entries: [ready] };

test("collection imports validate and merge atomically with stable IDs and preserved edit history", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-transfer-"));
  const db = openCollectionDatabase(dir);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  assert.deepEqual(importCollection(db, archive), { imported: 1, skipped: 0 });
  assert.deepEqual(exportCollection(db), archive);
  const alias = {
    ...ready,
    id: "0".repeat(32),
    url: "https://twitter.com/another/status/100",
    result: { title: "Conflicting edit" },
  };
  assert.deepEqual(importCollection(db, { ...archive, entries: [alias, ready] }), {
    imported: 0,
    skipped: 2,
  });
  assert.deepEqual(exportCollection(db), archive);
  const another = { ...ready, id: "2".repeat(32), url: "https://x.com/other/status/2" };
  const broken = [
    { ...ready, id: "/invalid" },
    { ...ready, url: "file:///bin/ls" },
    { ...ready, created: 9e15 },
    { ...ready, url: "https://x.com/other/status/999" },
    { ...ready, result: { topics: 42 } },
    { ...ready, result: { title: "A", evidence: [{ kind: "Transcript", text: 3 }] } },
    { ...ready, result: { title: "A", _edited: ["unexpected"] } },
    { ...ready, result: { title: "A", field: true } },
  ];
  for (const bad of broken) {
    assert.throws(() => importCollection(db, { ...archive, entries: [another, bad] }));
    assert.deepEqual(exportCollection(db), archive);
  }
  assert.throws(() => importCollection(db, { ...archive, version: 2 }), /version/);
  assert.throws(() => importCollection(db, { entries: [] }), /collection JSON/);
});

test("web and local CLI share one portable file without credentials or worker side effects", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-portable-"));
  const app = application(join(dir, "server"));
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise<void>((resolve) => app.server.close(() => resolve()));
    app.collection.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
  const owner = { cookie: "amarre_session=" + app.collection.access.session("Owner") };
  const token = app.collection.access.issue("Plugin");
  const delegated = {
    cookie: "amarre_session=" + app.collection.access.session("Delegated", token),
  };
  const post = (data: unknown, headers: Record<string, string>) =>
    fetch(base + "/api/collection/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
  for (const headers of [{}, delegated, { authorization: "Bearer " + token }] as Record<
    string,
    string
  >[]) {
    assert.equal((await post(archive, headers)).status, 403);
    assert.equal((await fetch(base + "/api/collection/export", { headers })).status, 403);
  }
  const response = await post(archive, owner);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { imported: 1, skipped: 0 });
  const field = await (await fetch(base + "/api/field", { headers: owner })).json();
  assert.equal(field.entries[0].id, freshId);
  const pending = app.collection.capture("https://x.com/example/status/201");
  app.collection.db.prepare("UPDATE entries SET state='Reading post' WHERE id=?").run(pending.id);
  const responseFile = await fetch(base + "/api/collection/export", { headers: owner });
  assert.match(responseFile.headers.get("content-disposition")!, /attachment;.*\.json/);
  assert.equal(responseFile.headers.get("cache-control"), "no-store");
  const payload = await responseFile.text();
  for (const secret of [
    token,
    app.collection.access.key("inbox"),
    app.collection.access.key("pair"),
  ])
    assert.ok(!payload.includes(secret));
  const file = join(dir, "from-web.json");
  writeFileSync(file, payload);
  const target = join(dir, "imported");
  const cli = (args: string[], directory = target) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), ...args],
      { encoding: "utf8", env: { ...process.env, AMARRE_DATA: directory } },
    );
  assert.equal(cli(["import", file]).status, 0);
  const again = cli(["import", file]);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /Skipped 2/);
  const out = join(dir, "from-cli.json");
  assert.equal(cli(["export", out]).status, 0);
  if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.notEqual(cli(["export", file]).status, 0);
  assert.equal(readFileSync(file, "utf8"), payload);
  const restored = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(
    restored.entries.find((e: typeof ready) => e.id === freshId),
    ready,
  );
  const interrupted = restored.entries.find((e: typeof ready) => e.id === pending.id);
  assert.equal(interrupted.state, "Needs attention");
  assert.match(interrupted.error, /Reprocess/);
  // Restore from CLI into the live server. A running worker must keep its claim.
  const restoredNote = { ...ready, id: "3".repeat(32), url: "https://x.com/example/status/333" };
  writeFileSync(file, JSON.stringify({ ...archive, entries: [restoredNote] }));
  assert.equal(cli(["import", file], join(dir, "server")).status, 0);
  const delta = await (
    await fetch(base + "/api/field?delta=1&since=" + encodeURIComponent(field.version), {
      headers: owner,
    })
  ).json();
  assert.ok(delta.updated.some((e: typeof ready) => e.id === restoredNote.id));
  assert.equal(delta.updated.find((e: typeof ready) => e.id === pending.id).state, "Reading post");
  assert.deepEqual(await (await post(restored, owner)).json(), { imported: 0, skipped: 2 });
  assert.equal((await post({ ...archive, version: 99 }, owner)).status, 400);
});
