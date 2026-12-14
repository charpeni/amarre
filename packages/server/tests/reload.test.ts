import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { application } from "#server/server";

test("reloads start with fresh paired data and only static assets can be revalidated", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-reload-"));
  const { server, settings, collection } = application(dir);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    collection.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const cookie = "amarre_session=" + collection.access.session("Reload test");
  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(base + path, { headers: { cookie, ...headers } });
  const statePattern = /<script type="application\/json" id="initial-state">([^<]*)<\/script>/;
  const setup = await (await get("/")).text();
  assert.deepEqual(
    JSON.parse(setup.match(statePattern)![1]),
    await (await get("/api/summary-settings")).json(),
  );
  const fixtureKey = "private-test-fixture";
  await settings.save({
    provider: "openai",
    model: "gpt-4.1-mini",
    key: fixtureKey,
    speech: "off",
  });
  assert.ok(!(await (await get("/settings")).text()).includes(fixtureKey));
  const title = "Literal </script> & $& in a saved title";
  collection.db
    .prepare(
      "INSERT INTO entries(id,identity,url,source,created,state,result) VALUES('note','note','https://x.com/example/status/123','X',1,'Ready',?)",
    )
    .run(JSON.stringify({ title, topics: [] }));
  const page = await get("/");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const state = JSON.parse((await page.text()).match(statePattern)![1]);
  assert.equal(state.entries[0].title, title);
  assert.deepEqual(state, await (await get("/api/field?brief=1")).json());
  assert.deepEqual(
    await (await get("/api/field?delta=1&since=" + encodeURIComponent(state.version))).json(),
    { version: state.version },
  );
  collection.db.prepare("DELETE FROM entries WHERE id='note'").run();
  assert.deepEqual(JSON.parse((await (await get("/")).text()).match(statePattern)![1]).entries, []);
  const asset = await get("/app.js");
  const etag = asset.headers.get("etag")!;
  assert.ok(etag);
  assert.equal((await get("/app.js", { "if-none-match": etag })).status, 304);
  await fetch(base + "/api/unpair", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal((await get("/app.js", { "if-none-match": etag })).status, 401);
  for (const path of ["/", "/settings"]) {
    const unpaired = await get(path);
    assert.equal(unpaired.headers.get("cache-control"), "no-store");
    const html = await unpaired.text();
    assert.match(html, /Pair this device/);
    assert.doesNotMatch(html, /id="initial-state"/);
  }
});
