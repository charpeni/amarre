import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright-core";

// Exercise the actual npm executable outside the workspace, with a disposable
// collection. The runner provides Chrome. No model or social account is needed.
const dir = mkdtempSync(join(tmpdir(), "amarre-installed-"));
const data = join(dir, "collection");
try {
  execFileSync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", resolve("artifacts/amarre.tgz")],
    { cwd: dir, stdio: "inherit" },
  );
  const server = spawn(
    join(dir, "node_modules/.bin/amarre"),
    ["--bind", "127.0.0.1", "--port", "0"],
    {
      cwd: dir,
      env: { ...process.env, AMARRE_DATA: data, AMARRE_ENGINE: join(dir, "engine") },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = once(server, "exit");
  let browser: Browser | undefined;
  try {
    const [output] = await once(server.stdout, "data", { signal: AbortSignal.timeout(15000) });
    const origin = /http:\/\/127\.0\.0\.1:\d+/.exec(String(output))?.[0];
    assert.ok(origin, "The installed CLI must report a loopback URL");
    browser = await chromium.launch({
      executablePath:
        process.env.CHROME_BIN ||
        execFileSync("which", ["google-chrome"], { encoding: "utf8" }).trim(),
    });
    const context = await browser.newContext({ baseURL: origin });
    context.setDefaultTimeout(10000);
    await context.route("**/*", (route) =>
      route
        .request()
        .url()
        .startsWith(origin + "/")
        ? route.continue()
        : route.abort(),
    );
    const post = async (path: string, data: object) => {
      const response = await context.request.post(path, { data });
      assert.ok(response.ok(), path + " returned " + response.status());
      return response.json();
    };
    await post("/api/pair", {
      code: readFileSync(join(data, "pairing_code"), "utf8").trim(),
      browser: true,
    });
    await post("/api/setup", { provider: "local", speech: "off" });
    const entry = {
      id: "a".repeat(32),
      url: "https://x.com/example/status/123",
      created: Date.now(),
      state: "Pending",
      supplied: "",
      error: "",
      result: {
        title: "A walkthrough",
        summary: "Prompts that feel overly ambitious",
        evidence: [{ kind: "Transcript", text: "transcript-only phrase" }],
      },
    };
    const other = {
      ...entry,
      id: "b".repeat(32),
      url: "https://www.instagram.com/p/second/",
      state: "Needs attention",
      result: {},
    };
    const ready = {
      ...entry,
      id: "c".repeat(32),
      url: "https://x.com/example/status/456",
      state: "Ready",
      result: { title: "Another post" },
    };
    const imported = await post("/api/collection/import", {
      format: "amarre-collection",
      version: 1,
      entries: [entry, other, ready],
    });
    assert.equal(imported.paused, 1);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (dialog) => dialog.accept());
    const html = await page.goto("/#field/" + entry.id);
    assert.doesNotMatch(await html!.text(), /transcript-only/);
    await page.locator("amarre-tweet details[open]").waitFor();
    await page.locator("[data-field=edit]").waitFor();
    assert.match(await page.innerText("dialog"), /unfinished processing/);
    assert.match((await page.textContent("#entry-card")) ?? "", /transcript-only/);
    await page.click("[data-field=remove-entry]");
    await page.click("#toast button");
    await page.locator("[data-field=menu]").waitFor();
    await page.click(".search-invitation");
    await page.fill("#field-search", "ambitious transcript-only");
    await page.locator(".garden-row mark").first().waitFor();

    const key = "amarre-learning-desk.v1";
    const notes = [ready, other].map(({ url }, i) => ({
      id: String(i),
      title: "Copy " + i,
      body: "Private text",
      summary: "Private text",
      url,
      source: i ? "Instagram" : "X",
      question: "Why?",
      practice: "",
      topics: [],
      sample: false,
      due: 0,
      repetitions: 0,
      created: Date.now(),
      cover: null,
    }));
    await page.evaluate(({ key, notes }) => localStorage.setItem(key, JSON.stringify(notes)), {
      key,
      notes,
    });
    await page.goto("/#library");
    await page.reload();
    await page.fill("#search", "transcript-only");
    await page.locator(".note-row mark").first().waitFor();
    await page.fill("#search", "");
    await page.click('[data-action="import"]');
    const preview = async () => {
      await page.fill(
        '[name="messages"]',
        "My private DM: " + ready.url + " " + other.url + " " + ready.url,
      );
      await page.click("#import-form button[type=submit]");
      await page.check('[name="replaceCopies"]');
      assert.equal(await page.locator("#import-preview li").count(), 2);
    };
    await preview();
    await page.setInputFiles("#import-file", {
      name: "large.txt",
      mimeType: "text/plain",
      buffer: Buffer.alloc(5000001),
    });
    assert.equal(await page.locator("#import-preview button").count(), 0);
    // Finish the previous read after its replacement, as can happen with a
    // large export immediately followed by a smaller selection.
    await page.evaluate(() => {
      const read = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== "slow.txt") return read.call(this);
        return new Promise<string>((resolve) =>
          window.addEventListener("finish-read", () => resolve("https://x.com/stale/status/999"), {
            once: true,
          }),
        );
      };
    });
    const choose = (name: string, url: string) =>
      page.setInputFiles("#import-file", {
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(url),
      });
    await choose("slow.txt", entry.url);
    await choose("new.txt", "https://x.com/new/status/222");
    await page.locator("#import-preview li").waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event("finish-read")));
    assert.deepEqual(await page.locator("#import-preview li").allTextContents(), [
      "https://x.com/new/status/222",
    ]);
    await preview();
    // These URLs already exist, so capture cannot start any external reads.
    const captures: string[] = [];
    await page.route("**/api/collect", (route) => {
      const body = route.request().postDataJSON();
      captures.push(body.url);
      if (![ready.url, other.url].includes(body.url) || JSON.stringify(body).includes("private DM"))
        return route.abort();
      return route.continue();
    });
    await page.click("#import-preview button");
    await page.locator("#remove-copies:enabled").waitFor();
    assert.deepEqual(captures, [ready.url, other.url]);
    assert.deepEqual(await page.locator("#cleanup-list li strong").allTextContents(), ["Copy 0"]);
    await page.click("#remove-copies");
    await page.locator("#cleanup-list li").waitFor({ state: "detached" });
    const saved = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), key);
    assert.deepEqual(await saved(), [notes[1]]);
    await page.click('dialog [data-action="close"]');

    const second = await context.newPage();
    await second.goto("/#library");
    for (const tab of [page, second]) {
      await tab.click('[data-note="1"]');
      await tab.click('[data-edit="1"]');
    }
    await page.fill("#note-form [name=body]", "First tab");
    await page.click("#note-form [type=submit]");
    await second.fill("#note-form [name=title]", "Second tab");
    await second.click("#note-form [type=submit]");
    const [updated] = await saved();
    assert.equal(updated.body, "First tab");
    assert.equal(updated.title, "Second tab");
    assert.deepEqual(errors, []);
    console.log(
      "Installed CLI passed pairing, X preview, search, Trash, Slack cleanup and two-tab editing.",
    );
  } finally {
    server.kill();
    await Promise.all([exited, browser?.close()]);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
