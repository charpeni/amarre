import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { hash } from "#server/core";
import { fetchModel } from "#server/models";
import { Settings } from "#server/providers";
import { transcribe } from "#server/analysis";
import { Collection } from "#server/collection";

test("explicit model install resumes a partial file, serializes concurrent writes and verifies bytes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-model-test-"));
  const target = join(dir, "test.bin");
  const content = Buffer.from("small model fixture");
  const ranges: (string | undefined)[] = [];
  const source = createServer((req, res) => {
    const range = req.headers.range;
    ranges.push(range);
    if (range) {
      const first = Number(range.match(/\d+/)?.[0]);
      res.writeHead(206, {
        "content-range": "bytes " + first + "-" + (content.length - 1) + "/" + content.length,
      });
      res.end(content.subarray(first));
    } else res.end(content);
  });
  source.listen(0, "127.0.0.1");
  await once(source, "listening");
  t.after(async () => {
    await new Promise<void>((r) => source.close(() => r()));
    rmSync(dir, { recursive: true });
  });
  const address = source.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port + "/fixture";
  const spec = {
    file: "test.bin",
    size: content.length,
    hash: hash(content.toString()).toString("hex"),
  };
  writeFileSync(target + ".part", content.subarray(0, 5));
  await Promise.all([fetchModel(dir, spec, url), fetchModel(dir, spec, url)]);
  assert.deepEqual(ranges, ["bytes=5-"]);
  assert.deepEqual(readFileSync(target), content);
  assert.ok(!existsSync(target + ".part"));
  rmSync(target);
  await assert.rejects(fetchModel(dir, { ...spec, hash: "invalid" }, url), /did not match/);
  assert.ok(!existsSync(target));
  assert.ok(!existsSync(target + ".part"));
});

test("ElevenLabs receives the extracted audio with its own key", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-speech-test-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "track.wav");
  writeFileSync(file, "fixture audio");
  const settings = new Settings(dir);
  await settings.save({
    provider: "openai",
    key: "summary-key",
    speech: "elevenlabs",
    speechKey: "speech-key",
  });
  let checked = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.elevenlabs.io/v1/speech-to-text");
    assert.equal(new Headers(init.headers).get("xi-api-key"), "speech-key");
    assert.equal(init.redirect, "error");
    const form = init.body as FormData;
    assert.equal(form.get("model_id"), "scribe_v2");
    assert.equal(form.get("timestamps_granularity"), "none");
    assert.equal(await (form.get("file") as Blob).text(), "fixture audio");
    assert.deepEqual([...form.keys()], ["model_id", "timestamps_granularity", "file"]);
    checked = true;
    return Response.json({ text: "Words" });
  });
  const initial = settings.current();
  assert.equal(await transcribe(initial, file, settings), "Words");
  assert.ok(checked);
  checked = false;
  await settings.save({ provider: "local", speech: "off" });
  await assert.rejects(transcribe(initial, file, settings), /settings changed/);
  await settings.save({ provider: "local", speech: "elevenlabs", speechKey: "different-key" });
  await assert.rejects(transcribe(initial, file, settings), /settings changed/);
  assert.equal(checked, false);
});

test("worker retries a locked final write without rerunning inference", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-lock-test-"));
  let runs = 0;
  const path = join(dir, "collection.sqlite3");
  let lock: DatabaseSync;
  const c = new Collection(
    dir,
    async (url) => {
      runs++;
      lock = new DatabaseSync(path);
      lock.exec("BEGIN EXCLUSIVE");
      setTimeout(() => {
        lock.exec("ROLLBACK");
        lock.close();
      }, 700);
      return { url, title: "Recovered" };
    },
    () => true,
  );
  t.after(() => {
    c.stop();
    c.db.close();
    rmSync(dir, { recursive: true });
  });
  c.capture("https://x.com/test/status/1");
  let degraded = false;
  for (let i = 0; i < 100; i++) {
    await wait(50);
    if (!c.databaseOk) {
      degraded = true;
      continue;
    }
    if (c.documents().length) break;
  }
  assert.ok(degraded);
  assert.equal(runs, 1);
  assert.equal(c.documents()[0].fields.title, "Recovered");
});

test("local downloads require an executable and complete weights before showing ready", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-runtime-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // The isolated process has its own engine and PATH. Sparse fixtures avoid any download.
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import assert from "node:assert/strict";
    import { chmodSync, mkdirSync, writeFileSync, truncateSync } from "node:fs";
    import { join } from "node:path";
    import { Models } from ${JSON.stringify(import.meta.resolve("#server/models"))};
    const engine = process.env.AMARRE_ENGINE;
    const models = new Models();
    const folder = join(engine, "models");
    mkdirSync(folder);
    assert.equal(models.status().summary, "needs-runtime");
    assert.throws(() => models.install("summary"), /Install llama-cli/);
    const file = join(folder, "summary.gguf");
    writeFileSync(file, "partial");
    truncateSync(file, 1117320736);
    assert.equal(models.status().summary, "weights-only");
    const binaries = join(engine, "bin");
    mkdirSync(binaries);
    const cli = join(binaries, process.platform === "win32" ? "llama-cli.exe" : "llama-cli");
    writeFileSync(cli, "");
    chmodSync(cli, 0o755);
    assert.equal(models.status().summary, "installed");
    truncateSync(file, 7);
    assert.equal(models.status().summary, "missing");
    assert.throws(() => models.install("speech"), /Install whisper-cli/);
  `,
    ],
    { env: { ...process.env, AMARRE_ENGINE: dir, PATH: dir }, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
});
