import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { application } from "#server/server";
import { Collection } from "#server/collection";
import { hash, logFailure, type JsonObject } from "#server/core";
import { clearedSourceWarning, excerptCard, merge } from "#server/sync";

test("existing collection and pairing credentials survive the migration", () => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-migrate-"));
  const path = join(dir, "collection.sqlite3");
  const legacy = new DatabaseSync(path);
  legacy.exec(
    "CREATE TABLE browser_sessions(digest TEXT PRIMARY KEY,expires INTEGER NOT NULL); CREATE TABLE secrets(name TEXT PRIMARY KEY,value TEXT NOT NULL); INSERT INTO secrets VALUES('owner','old-device'),('inbox','old-shortcut'),('pair','old-code')",
  );
  legacy
    .prepare("INSERT INTO browser_sessions VALUES(?,?)")
    .run(hash("old-browser").toString("hex"), Date.now() / 1000 + 1000);
  legacy.close();
  const oldFile = join(dir, "Pair this device.txt");
  const pairingFile = join(dir, "pairing_code");
  writeFileSync(oldFile, "Amarre pairing code: old-code\n", { mode: 0o600 });
  const c = new Collection(
    dir,
    async () => ({}),
    () => false,
  );
  try {
    assert.ok(c.access.browser("old-browser", true));
    assert.ok(c.access.bearer("old-device"));
    assert.ok(c.access.pair("old-code", "local"));
    c.access.syncPairingFile();
    assert.equal(existsSync(oldFile), false);
    assert.equal(readFileSync(pairingFile, "utf8"), "old-code\n");
    c.access.syncPairingFile();
    assert.equal(readFileSync(pairingFile, "utf8"), "old-code\n");
    assert.equal(statSync(pairingFile).mode & 0o777, 0o600);
    c.access.rotate("pair");
    const rotated = readFileSync(pairingFile, "utf8").trimEnd();
    assert.ok(c.access.pair(rotated, "local"));
    assert.equal(c.access.pair("old-code", "local"), false);
    assert.equal(statSync(pairingFile).mode & 0o777, 0o600);
    assert.equal(c.access.key("inbox"), "old-shortcut");
    const token = c.access.issue("New vault");
    const session = c.access.session("Vault browser", "old-device");
    assert.ok(c.access.browser(session));
    assert.equal(c.access.browser(session, true), false);
    c.access.revoke("legacy");
    assert.equal(c.access.browser(session), false);
    assert.equal(c.access.bearer("old-device"), false);
    assert.ok(c.access.bearer(token));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  } finally {
    c.stop();
    c.db.close();
    rmSync(dir, { recursive: true });
  }
});

test("merge keeps edited and legacy fields, previous evidence and successful summaries", () => {
  const old = {
    title: "My title",
    summary: "Old",
    topics: ["Data"],
    method: "Local AI",
    evidence: [{ kind: "Transcript", text: "Audio" }],
    _edited: ["title"],
  };
  const fresh = {
    title: "Generated",
    summary: "New",
    method: "New AI",
    topics: ["Systems"],
    evidence: [{ kind: "Post text", text: "Post" }],
  };
  const r = merge(old, fresh);
  assert.equal(r.title, "My title");
  assert.equal(r.summary, "New");
  assert.equal(r.evidence.length, 2);
  const fallback = merge(old, { ...fresh, method: "Source excerpt" });
  assert.equal(fallback.method, old.method);
  assert.deepEqual(fallback.topics, old.topics);
  const legacy = merge(
    { title: "Legacy", summary: "Edited elsewhere", method: "Previous model" },
    fresh,
  );
  assert.equal(legacy.summary, "Edited elsewhere");
  assert.equal(legacy.method, "Previous model");
  assert.equal(merge({ summary: "Legacy without attribution" }, fresh).method, undefined);
  assert.equal(merge({ ...old, _edited: ["summary"] }, fresh).method, "Local AI");
  const text = "Original excerpt";
  const regenerated = merge(
    {
      ...excerptCard(text),
      title: "Edited before upgrade",
      evidence: [{ kind: "Post text", text }],
    },
    fresh,
  );
  assert.equal(regenerated.title, "Edited before upgrade");
  assert.equal(regenerated.summary, fresh.summary);
  assert.equal(regenerated.method, fresh.method);
  assert.deepEqual(regenerated.evidence, fresh.evidence);
  const caption = "🌱 first line\r\n" + "🌱".repeat(600);
  const unicodeLegacy = {
    method: "Source excerpt",
    title: "🌱 first line",
    summary: Array.from(caption).slice(0, 450).join(""),
    evidence: [{ kind: "Post text", text: caption }],
  };
  assert.equal(merge(unicodeLegacy, fresh).summary, fresh.summary);
});

test("partial media retries replace evidence for the recovered attachment only", () => {
  for (const kind of ["Transcript", "On-screen text"]) {
    const first = { kind, attachmentId: "media:A", text: "Same words" };
    const second = { ...first, attachmentId: "media:B" };
    const fresh = { ...first, text: "Revised reading" };
    const legacy = { kind, text: "Another clip from before the upgrade" };
    const old = { evidence: [second, first, legacy] };
    const retry = merge(old, { evidence: [fresh] });
    assert.deepEqual(retry.evidence, [second, legacy, fresh]);
    assert.deepEqual(merge(retry, { evidence: [fresh] }).evidence, retry.evidence);
    const identified = { ...legacy, attachmentId: "media:C" };
    assert.deepEqual(merge(retry, { evidence: [identified] }).evidence, [
      second,
      fresh,
      identified,
    ]);
    assert.deepEqual(
      merge({ evidence: [first] }, { evidence: [second] }, { duplicate: true }).evidence,
      [first, second],
    );
  }
});

test("legacy whitespace changes and partial OCR keep a single best available reading", () => {
  const transcript = { kind: "Transcript", attachmentId: "media:A", text: "Hello\nworld" };
  const legacy = { kind: "Transcript", text: "Hello world " };
  const other = { kind: "Transcript", text: "Other clip" };
  assert.deepEqual(merge({ evidence: [legacy, other] }, { evidence: [transcript] }).evidence, [
    other,
    transcript,
  ]);
  const full = {
    kind: "On-screen text",
    attachmentId: "media:B",
    text: "Slide one\nSlide two",
    partial: false,
  };
  const first = { ...full, text: "Slide one", partial: true };
  const second = { ...first, text: "Slide two" };
  assert.deepEqual(merge({ evidence: [full] }, { evidence: [first] }).evidence, [full]);
  const partial = merge({ evidence: [first] }, { evidence: [second] });
  assert.deepEqual(partial.evidence, [{ ...full, partial: true }]);
  assert.deepEqual(merge(partial, { evidence: [full] }).evidence, [full]);
});

test("partial OCR extends an indexed reading from before frame coverage was recorded", () => {
  const old = {
    kind: "On-screen text",
    attachmentId: "media:B",
    text: "First slide\nSecond slide",
  };
  const fresh = { ...old, text: "  SECOND   slide\nLast slide", partial: true };
  const result = merge({ evidence: [old] }, { evidence: [fresh] });
  assert.deepEqual(result.evidence, [{ ...old, text: old.text + "\nLast slide", partial: true }]);
  assert.deepEqual(merge(result, { evidence: [fresh] }).evidence, result.evidence);
  const complete = { ...old, text: "Complete OCR", partial: false };
  assert.deepEqual(merge(result, { evidence: [complete] }).evidence, [complete]);
  assert.deepEqual(merge({ evidence: [complete] }, { evidence: [fresh] }).evidence, [complete]);
});

test("diagnostics classify common failures without printing private error metadata", (t) => {
  const logs = t.mock.method(console, "error", () => {});
  const secret = "private-error-metadata";
  const cases: [Error, string][] = [
    [new TypeError(secret), "type error"],
    [new RangeError(secret), "range error"],
    [new DOMException(secret, "TimeoutError"), "timeout"],
    [
      new TypeError(secret, { cause: Object.assign(new Error(secret), { code: "ECONNREFUSED" }) }),
      "ECONNREFUSED",
    ],
    [Object.assign(new Error(secret), { name: secret, code: secret }), "unexpected error"],
  ];
  for (const [error, expected] of cases) {
    logFailure("Process inbox entry", error);
    assert.deepEqual(logs.mock.calls.at(-1)?.arguments, ["Process inbox entry (" + expected + ")"]);
  }
});

test("paired HTTP workflow, durable queue, field changes, Obsidian reconciliation and rotation", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-server-"));
  const url = "https://www.instagram.com/p/Example/";
  const app = application(dir, async (_url, text, stage) => {
    await stage("Reading media");
    return {
      url,
      method: "Local AI",
      title: "Réparer 🌱",
      summary: "Before",
      question: "Why?",
      topics: ["Systems"],
      takeaways: [],
      author: "tester",
      evidence: [{ kind: "Post text", text: text || "First" }],
      warnings: [],
    };
  });
  const { collection: c, server } = app;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port;
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    c.db.close();
    rmSync(dir, { recursive: true });
  });
  const call = (
    path: string,
    input?: JsonObject,
    headers: Record<string, string> = {},
    method?: string,
  ) =>
    fetch(base + path, {
      method: method ?? (input ? "POST" : "GET"),
      headers: { "content-type": "application/json", ...headers },
      body: input ? JSON.stringify(input) : undefined,
    });
  for (const path of ["/", "/settings", "/index.html", "/Amarre.html"])
    assert.match(await (await call(path)).text(), /id="pair"/);
  for (const path of [
    "/app.js",
    "/api/field",
    "/api/obsidian",
    "/api/phone",
    "/about",
    "/integrations/amarre-sync.zip",
  ])
    assert.equal((await call(path)).status, 401);
  for (const path of ["/app.js", "/api/field", "/integrations/amarre-sync.zip"]) {
    const head = await call(path, undefined, {}, "HEAD");
    assert.equal(head.status, 401, path);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("cache-control"), "no-store");
  }
  const wordmark = await call("/assets/wordmark.css");
  assert.equal(wordmark.status, 200);
  assert.match(wordmark.headers.get("content-type") ?? "", /text\/css/);
  const mark = await call("/assets/mark.svg");
  const markHead = await call("/assets/mark.svg", undefined, {}, "HEAD");
  assert.equal(mark.status, 200);
  assert.equal(markHead.status, 200);
  assert.equal(markHead.headers.get("content-type"), "image/svg+xml");
  assert.equal(
    Number(markHead.headers.get("content-length")),
    (await mark.arrayBuffer()).byteLength,
  );
  assert.equal(await markHead.text(), "");
  assert.equal((await call("/healthz")).status, 204);
  assert.equal((await call("/api/setup", {})).status, 401);
  const code = c.access.key("pair");
  assert.equal((await call("/api/pair", { code: "incorrect" })).status, 403);
  const crossOrigin = await call(
    "/api/pair",
    { code, browser: true },
    { origin: "https://example.test" },
  );
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get("set-cookie"), null);
  const pairing = await call("/api/pair", { code, browser: true }, { origin: base });
  const cookie = pairing.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  const browser = { cookie: cookie.split(";")[0] };
  assert.match(await (await call("/", undefined, browser)).text(), /id="preferences"/);
  assert.equal((await call("/app.js", undefined, browser, "HEAD")).status, 200);
  assert.equal((await call("/api/missing", undefined, browser)).status, 404);
  assert.equal(
    (await call("/api/collect", { url }, { ...browser, "content-type": "text/plain" })).status,
    415,
  );
  const longText = "x".repeat(4500);
  const tooLong = await call("/api/read-post", { url: longText }, browser);
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).error, "Invalid request length.");
  const obsidianPayload = await call(
    "/api/obsidian",
    { id: "missing", padding: longText },
    browser,
  );
  assert.equal(obsidianPayload.status, 400);
  assert.match((await obsidianPayload.json()).error, /editable fields/);
  const phone = await (await call("/api/phone", undefined, browser)).json();
  const capture = await (await call(phone.path, { url })).json();
  assert.equal(capture.state, "Queued");
  assert.equal((await (await call(phone.path, { url })).json()).id, capture.id);
  assert.equal((await call("/api/setup", { provider: "openai" }, browser)).status, 400);
  const setup = await Promise.all([
    call("/api/setup", { provider: "local", speech: "off" }, browser),
    call("/api/setup", { provider: "local" }, browser),
  ]);
  assert.deepEqual(setup.map((r) => r.status).sort(), [200, 409]);
  assert.match(await (await call("/", undefined, browser)).text(), /id="nav"/);

  async function settled() {
    for (let i = 0; i < 300; i++) {
      const snap = await (await call("/api/field", undefined, browser)).json();
      if (snap.entries.length && snap.entries.every((r: JsonObject) => r.state === "Ready"))
        return snap;
      await sleep(10);
    }
    throw Error("Queue did not settle.");
  }

  const first = await settled();
  const original = (await (await call("/api/obsidian", undefined, browser)).json()).entries[0];
  assert.deepEqual(
    await (await call("/api/field?since=" + first.version, undefined, browser)).json(),
    { version: first.version },
  );
  await call("/api/topics", { id: capture.id, topics: ["Hardware"] }, browser);
  const edit = { ...original, fields: { ...original.fields, summary: "Written in Obsidian" } };
  const merged = await (await call("/api/obsidian", edit, browser)).json();
  assert.deepEqual(merged.fields.topics, ["Hardware"]);
  assert.equal(merged.fields.summary, edit.fields.summary);
  assert.deepEqual(await (await call("/api/obsidian", edit, browser)).json(), merged);
  assert.equal(
    (
      await call(
        "/api/obsidian",
        { ...edit, fields: { ...edit.fields, summary: "Conflicting change" } },
        browser,
      )
    ).status,
    409,
  );
  assert.equal(
    (await call("/api/obsidian", { ...merged, fields: { ...merged.fields, title: "" } }, browser))
      .status,
    400,
  );
  const delta = await (
    await call("/api/field?delta=1&since=" + first.version, undefined, browser)
  ).json();
  assert.equal(delta.updated[0].summary, edit.fields.summary);
  assert.deepEqual(delta.removed, []);
  const initialSource = first.entries[0].sourceRevision;
  const retry = (options: JsonObject) =>
    call("/api/retry", { id: capture.id, ...options }, browser);
  assert.equal((await retry({ text: "Supplied", sourceRevision: initialSource })).status, 202);
  const corrected = (await settled()).entries[0];
  assert.equal(corrected.summary, edit.fields.summary);
  assert.notEqual(corrected.sourceRevision, initialSource);
  // The second device opened the note before the first one added its source text.
  assert.equal(
    (await retry({ text: "Conflicting draft", sourceRevision: initialSource })).status,
    409,
  );
  assert.equal((await retry({ text: "" })).status, 409);
  assert.equal((await retry({ sourceRevision: initialSource })).status, 202);
  assert.equal((await settled()).entries[0].supplied, "Supplied");
  assert.equal((await retry({ sourceRevision: initialSource, text: "" })).status, 202);
  assert.equal((await settled()).entries[0].sourceRevision, corrected.sourceRevision);
  assert.equal(
    (
      await call(
        "/api/retry",
        {
          id: capture.id,
          text: "",
          sourceRevision: corrected.sourceRevision,
          replaceRevision: original.revision,
        },
        browser,
      )
    ).status,
    409,
  );
  const alias = "https://www.instagram.com/share/reel/Alias/";
  const other = await (await call(phone.path, { url: alias })).json();
  const after = await settled();
  assert.equal(after.entries.length, 1);
  assert.equal(after.entries[0].id, capture.id);
  assert.equal(after.entries[0].supplied, "Supplied");
  assert.deepEqual(after.entries[0].evidence, [
    { kind: "Post text", text: "Supplied" },
    { kind: "Post text", text: "First" },
    { kind: "Your source text", text: "Supplied" },
  ]);
  const changes = await (
    await call("/api/field?delta=1&since=" + delta.version, undefined, browser)
  ).json();
  assert.ok(changes.removed.includes(other.id));
  const regenerate = await call(
    "/api/retry",
    {
      id: capture.id,
      text: "",
      sourceRevision: after.entries[0].sourceRevision,
      replaceRevision: after.entries[0].revision,
    },
    browser,
  );
  assert.equal(regenerate.status, 202);
  const regenerated = (await settled()).entries[0];
  assert.equal(regenerated.summary, "Before");
  assert.deepEqual(regenerated.topics, ["Systems"]);
  assert.deepEqual(regenerated.evidence, [{ kind: "Post text", text: "First" }]);
  const token = (await (await call("/api/pair", { code, device: "Vault" })).json()).token;
  const integration = { authorization: "Bearer " + token };
  const exchanged = (await call("/api/session", {}, integration)).headers
    .get("set-cookie")!
    .split(";")[0];
  assert.equal((await call("/api/devices", undefined, { cookie: exchanged })).status, 403);
  const devices = (await (await call("/api/devices", undefined, browser)).json()).devices;
  await call(
    "/api/devices/revoke",
    { id: devices.find((d: JsonObject) => d.label === "Vault").id },
    browser,
  );
  assert.equal((await call("/api/session", undefined, integration)).status, 401);
  assert.equal((await call("/api/session", undefined, { cookie: exchanged })).status, 401);
  await call("/api/devices/rotate", { secret: "inbox" }, browser);
  assert.equal((await call(phone.path, { url })).status, 403);
  await call("/api/unpair", {}, browser);
  assert.equal((await call("/api/field", undefined, browser)).status, 401);
});

test("retry intent survives restart, failed retries protect edits, and evidence reflects the current source", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-retry-"));
  const url = "https://x.com/example/status/830";
  const logs = t.mock.method(console, "error", () => {});
  let outcome: "fail" | "fallback" | "success" = "fail";
  let enabled = false;
  const open = () =>
    new Collection(
      dir,
      async () => {
        if (outcome === "fail") throw new Error("private-sentinel-in-error");
        return {
          ...excerptCard("New caption"),
          title: "New title",
          summary: outcome === "fallback" ? "Excerpt" : "New summary",
          method: outcome === "fallback" ? "Source excerpt" : "New model",
          evidence: [{ kind: "Post text", text: "New caption" }],
        };
      },
      () => enabled,
    );
  let c = open();
  t.after(() => {
    c.stop();
    c.db.close();
    rmSync(dir, { recursive: true });
  });
  const { id } = c.capture(url);
  const old = {
    ...excerptCard("old"),
    title: "My old title",
    summary: "My old summary",
    method: "Previous model",
    evidence: [
      { kind: "Post text", text: "Old caption" },
      { kind: "Your source text", text: "Delete me" },
      { kind: "Transcript", text: "Earlier transcript" },
    ],
  };
  c.db
    .prepare("UPDATE entries SET state='Ready',supplied=?,result=? WHERE id=?")
    .run("Delete me", JSON.stringify(old), id);
  const entry = () => c.snapshot(null, false).entries![0];
  const settled = async () => {
    for (let i = 0; i < 100 && entry().state !== "Ready"; i++) await sleep(10);
    assert.equal(entry().state, "Ready");
    return entry();
  };
  const revision = c.documents()[0].revision;
  c.retry({ id, text: "", sourceRevision: entry().sourceRevision, replaceRevision: revision });
  assert.ok(!JSON.stringify(entry()).includes("Delete me"));
  c.stop();
  c.db.close();
  enabled = true;
  c = open();
  c.wake();
  const failed = await settled();
  assert.equal(failed.summary, old.summary);
  assert.equal(failed.method, old.method);
  assert.ok(failed.warnings.includes(clearedSourceWarning));
  assert.ok(!JSON.stringify(failed).includes("private-sentinel"));
  assert.deepEqual(logs.mock.calls[0].arguments, ["Process inbox entry (unexpected error)"]);

  outcome = "fallback";
  c.retry({
    id,
    text: "Replacement",
    sourceRevision: entry().sourceRevision,
    replaceRevision: revision,
  });
  const fallback = await settled();
  assert.equal(fallback.summary, old.summary);
  assert.equal(fallback.method, old.method);
  assert.ok(fallback.warnings.includes(clearedSourceWarning));
  assert.deepEqual(fallback.evidence, [
    { kind: "Transcript", text: "Earlier transcript" },
    { kind: "Post text", text: "New caption" },
    { kind: "Your source text", text: "Replacement" },
  ]);
  outcome = "success";
  c.retry({ id });
  assert.equal((await settled()).title, old.title);
  c.retry({ id, text: "", sourceRevision: entry().sourceRevision, replaceRevision: revision });
  c.stop();
  c.db.close();
  c = open();
  c.wake();
  const fresh = await settled();
  assert.equal(fresh.title, "New title");
  assert.equal(fresh.summary, "New summary");
  assert.equal(fresh.method, "New model");
  assert.ok(!fresh.warnings?.includes(clearedSourceWarning));
  assert.ok(!JSON.stringify(fresh).includes("Replacement"));
});

test("API storage contention yields to other requests, recovers, and reports a retryable timeout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-request-lock-"));
  const { server, collection } = application(dir);
  const lock = new DatabaseSync(join(dir, "collection.sqlite3"));
  const inbox = collection.access.key("inbox");
  const cookie = "amarre_session=" + collection.access.session("Browser");
  const logs = t.mock.method(console, "error", () => {});
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:" + addr.port;
  t.after(async () => {
    lock.close();
    await new Promise<void>((r) => server.close(() => r()));
    collection.db.close();
    rmSync(dir, { recursive: true });
  });
  const capture = () =>
    fetch(base + "/inbox/" + inbox, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://x.com/example/status/2", text: "private-request-body" }),
    });
  lock.exec("BEGIN IMMEDIATE");
  const pending = capture();
  // Readers can still take a consistent snapshot while the other writer holds the lock.
  const field = await fetch(base + "/api/field", { headers: { cookie } });
  assert.equal(field.status, 200);
  await sleep(650);
  lock.exec("ROLLBACK");
  assert.equal((await (await pending).json()).message, "Saved to Amarre");
  assert.equal(collection.snapshot(null, false).entries?.length, 1);

  lock.exec("BEGIN EXCLUSIVE");
  const locked = fetch(base + "/api/field", { headers: { cookie } });
  assert.equal((await fetch(base + "/healthz")).status, 204);
  const busy = await locked;
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get("retry-after"), "1");
  assert.match((await busy.json()).error, /collection is busy/);
  lock.exec("ROLLBACK");
  assert.equal((await fetch(base + "/api/field", { headers: { cookie } })).status, 200);
  t.mock.method(collection, "capture", () => {
    throw Error("private-provider-detail");
  });
  const failed = await capture();
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "Amarre could not complete this request." });
  assert.ok(
    logs.mock.calls.some((call) => call.arguments[0] === "Request /inbox/* (unexpected error)"),
  );
  const diagnostic = JSON.stringify(logs.mock.calls.map((call) => call.arguments));
  for (const privateValue of [inbox, cookie, "private-request-body", "private-provider-detail"])
    assert.ok(!diagnostic.includes(privateValue));
});
