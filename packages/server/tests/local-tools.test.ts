import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { detectLocalTools } from "#server/local-tools";
import { application } from "#server/server";

test("discover commands and config markers without running commands or parsing credentials", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "amarre-detection-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, "bin"),
    codex = join(home, "codex"),
    config = join(home, "custom-opencode.jsonc");
  mkdirSync(bin);
  mkdirSync(codex);
  const env = { PATH: bin, CODEX_HOME: codex, OPENCODE_CONFIG: config };
  writeFileSync(join(codex, "auth.json"), "{}");
  assert.deepEqual(await detectLocalTools(env, home), []);
  const marker = join(home, "ran");
  writeFileSync(
    join(bin, process.platform === "win32" ? "claude.cmd" : "claude"),
    process.platform === "win32"
      ? '@echo off\r\necho ran > "' + marker + '"'
      : '#!/bin/sh\ntouch "' + marker + '"',
    { mode: 0o700 },
  );
  writeFileSync(join(codex, "config.toml"), "unparseable placeholder");
  writeFileSync(config, "unparseable placeholder");
  assert.deepEqual(await detectLocalTools(env, home), ["claude", "codex", "opencode"]);
  assert.equal(existsSync(marker), false);
});

test("only a directly paired browser on a loopback listener sees local setup suggestions", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "amarre-local-owner-"));
  const config = join(temp, "opencode.json");
  writeFileSync(config, "{}");
  const previous = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = config;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG;
    else process.env.OPENCODE_CONFIG = previous;
    rmSync(temp, { recursive: true, force: true });
  });
  for (const bind of ["127.0.0.1", "0.0.0.0"]) {
    const { server, collection } = application(join(temp, bind));
    server.listen(0, bind);
    await once(server, "listening");
    try {
      const url =
        "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/summary-settings";
      assert.equal((await fetch(url)).status, 401);
      const cookie = "amarre_session=" + collection.access.session("Desktop");
      const direct = await (await fetch(url, { headers: { cookie } })).json();
      assert.equal(direct.detectedTools.includes("opencode"), bind === "127.0.0.1");
      const integration = collection.access.issue("Vault");
      const token = await (
        await fetch(url, { headers: { authorization: "Bearer " + integration } })
      ).json();
      assert.deepEqual(token.detectedTools, []);
      const paired = collection.access.session("Vault", integration);
      const indirect = await (
        await fetch(url, { headers: { cookie: "amarre_session=" + paired } })
      ).json();
      assert.deepEqual(indirect.detectedTools, []);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      collection.db.close();
    }
  }
});
