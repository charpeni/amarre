import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import dns from "node:dns/promises";
import { setImmediate as flush, setTimeout as sleep } from "node:timers/promises";
import { once } from "node:events";
import { generateKeyPair, SignJWT, exportJWK } from "jose";
import { Settings } from "#server/providers";
import { makeEntry } from "#server/analysis";
import { merge } from "#server/sync";
import { application } from "#server/server";
import { checkedFetch, readPost, identify, mediaHost } from "#server/reader";
import { checkModel, ollamaUrl, ollamaModels, privateAddress } from "#server/ollama";
import type { JsonObject } from "#server/core";

const card = {
  title: "Query plans",
  summary: "Inspect query plans.",
  category: "Systems",
  concepts: ["SQLite", "Invented concept"],
  takeaways: ["Inspect the plan."],
  question: "Which index?",
};
const post = {
  body: "SQLite ".repeat(6000),
  url: "https://x.com/example/status/123",
  author: "private author",
  hasDescriptions: false,
};

function context(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "amarre-provider-"));
  t.after(() => rmSync(dir, { recursive: true }));
  return { dir, settings: new Settings(dir) };
}

function intercept(
  t: TestContext,
  fn: (url: string, init: RequestInit) => Promise<Response> | Response,
) {
  t.mock.method(globalThis, "fetch", (url: string, init: RequestInit = {}) =>
    fn(String(url), init),
  );
}

function prepare(s: Settings) {
  return makeEntry(
    post.url,
    "check indexes",
    async () => {},
    s,
    async () => post,
  );
}

test("an X preview cannot replace complete text but a shorter complete edit can", async (t) => {
  const { settings } = context(t);
  await settings.save({ provider: "glm", key: "test-key" });
  let mode = "fallback";
  let input = "";
  intercept(t, (url, init) => {
    if (url.startsWith("https://api.z.ai/")) {
      input = JSON.parse(String(init.body)).messages.at(-1).content;
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify(card) } }],
      });
    }
    if (url.startsWith("https://publish.twitter.com/"))
      return Response.json({
        html: '<blockquote class="twitter-tweet"><p>Preview…</p></blockquote>',
      });
    if (mode === "fallback") return new Response(null, { status: 503 });
    return Response.json({
      id_str: "123",
      text: "Edited",
      ...(mode === "partial" ? { note_tweet: {} } : {}),
    });
  });
  const old = { kind: "Post text", text: "A complete post with an important detail." };
  const read = () => makeEntry(post.url, "", async () => {}, settings, readPost, [old]);
  for (mode of ["fallback", "partial"]) {
    const next = await read();
    assert.match(input, /important detail/);
    assert.match(next.warnings.join(" "), /kept the previously saved/);
    assert.deepEqual(merge({ evidence: [old] }, next).evidence, [old]);
  }
  mode = "complete";
  const next = await read();
  assert.doesNotMatch(input, /important detail/);
  assert.deepEqual(merge({ evidence: [old] }, next).evidence, [
    { kind: "Post text", text: "Edited" },
  ]);
});

test("a change of provider during processing does not send evidence to either provider", async (t) => {
  const { settings } = context(t);
  let calls = 0;
  intercept(t, () => {
    calls++;
    return Response.json({});
  });
  await settings.save({ provider: "openai", key: "test-key" });
  const next = await makeEntry(
    post.url,
    "",
    async () => {},
    settings,
    async () => {
      await settings.save({ provider: "glm", key: "another-key" });
      return post;
    },
  );
  assert.equal(calls, 0);
  assert.match(next.warnings.join(" "), /settings changed/);
});

test("the queue regenerates from saved evidence when the post is offline and excludes cleared pasted text", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-offline-retry-"));
  const { collection, settings } = application(dir);
  t.after(() => {
    collection.stop();
    collection.db.close();
    rmSync(dir, { recursive: true });
  });
  let input = "";
  intercept(t, (url, init) => {
    if (!url.startsWith("https://api.z.ai/")) throw new Error("Offline post fixture");
    input = JSON.parse(String(init.body)).messages.at(-1).content;
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(card) } }],
    });
  });
  const { id } = collection.capture(post.url);
  const prior = {
    author: "original-author",
    title: "Before",
    summary: "Before",
    method: "Previous model",
    _edited: [],
    evidence: [
      { kind: "Post text", text: "Saved caption" },
      { kind: "Transcript", attachmentId: "media:A", text: "Recorded transcript" },
      { kind: "Your source text", text: "Removed draft" },
    ],
  };
  collection.db
    .prepare("UPDATE entries SET state='Ready',result=?,supplied=? WHERE id=?")
    .run(JSON.stringify(prior), "Removed draft", id);
  const snap = () => collection.snapshot(null, false).entries![0];
  await settings.save({ provider: "glm", key: "test-key", speech: "off" });
  collection.retry({
    id,
    text: "",
    sourceRevision: snap().sourceRevision,
    replaceRevision: snap().revision,
  });
  for (let i = 0; i < 150 && snap().state !== "Ready"; i++) await sleep(10);
  const result = snap();
  assert.equal(result.summary, card.summary);
  assert.equal(result.author, prior.author);
  assert.match(input, /Recorded transcript/);
  assert.match(input, /Saved caption/);
  assert.ok(!input.includes("Removed draft"));
  assert.deepEqual(result.evidence, prior.evidence.slice(0, 2));
});

test("settings upgrade retains prior choices and keeps credentials private", async (t) => {
  const { settings: s } = context(t);
  assert.equal(s.status().speech, "off");
  assert.equal(s.status().configured, false);
  writeFileSync(
    s.path,
    JSON.stringify({ provider: "anthropic", key: "previous", model: "claude" }),
  );
  assert.equal(s.current().speech, "whisper");
  await assert.rejects(s.save({ provider: "local" }, true));
  await s.save({ provider: "anthropic", speech: "elevenlabs", speechKey: "speech-only" });
  assert.equal(s.current().key, "previous");
  await assert.rejects(s.save({ provider: "glm" }));
  await s.save({ provider: "glm", key: "new-provider-key" });
  assert.equal(s.current().speech_key, "speech-only");
  assert.ok(!JSON.stringify(s.status()).includes("speech-only"));
  assert.equal(statSync(s.path).mode & 0o777, 0o600);
  await s.save({ provider: "local", speech: "off" });
  assert.ok(!readFileSync(s.path, "utf8").includes("new-provider-key"));
  assert.ok(!readFileSync(s.path, "utf8").includes("speech-only"));
});

test("API summaries send bounded excerpts, use provider formats, and redact failures", async (t) => {
  const { settings: s } = context(t);
  let reply: unknown,
    code = 200;
  const requests: { url: string; data: JsonObject; headers: Headers }[] = [];
  intercept(t, (url, init) => {
    assert.equal(init.redirect, "error");
    requests.push({ url, data: JSON.parse(String(init.body)), headers: new Headers(init.headers) });
    return Response.json(reply, { status: code });
  });
  for (const provider of ["openai", "xai", "anthropic", "glm", "opencode-go"]) {
    await s.save({ provider, key: "private-token", speech: "off" });
    reply =
      provider === "anthropic"
        ? {
            stop_reason: "end_turn",
            content: [{ type: "text", text: JSON.stringify(card) }],
          }
        : provider === "glm"
          ? { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(card) } }] }
          : provider === "opencode-go"
            ? {
                answers: {
                  category: { type: "choice", choice: "Systems" },
                  passage: { type: "choice", choice: "0" },
                },
              }
            : {
                status: "completed",
                output: [
                  {
                    type: "message",
                    content: [{ type: "output_text", text: JSON.stringify(card) }],
                  },
                ],
              };
    const entry = await prepare(s);
    assert.notEqual(entry.method, "Source excerpt");
    assert.equal(entry.evidence[0].text, post.body);
    assert.ok(!JSON.stringify(entry).includes("private-token"));
    const r = requests.at(-1)!;
    const body = JSON.stringify(r.data);
    assert.ok(!body.includes(post.url));
    assert.ok(!body.includes(post.author));
    assert.ok(body.length < 26000);
    assert.ok(body.includes("SQLite"));
    if (provider !== "opencode-go") assert.deepEqual(entry.topics, ["Systems", "SQLite"]);
    if (provider === "opencode-go") {
      assert.match(r.url, /systemone\/v1\/systemone$/);
      assert.ok(r.data.questions.category.criteria.Systems);
      assert.ok(r.data.questions.category.criteria["Models & ML"]);
      assert.equal(r.data.questions.category.criteria["AI & Machine Learning"], undefined);
      assert.match(r.data.questions.category.instructions, /lesson is about how models work/);
      assert.match(r.data.state, /SQLite/);
    }
    if (provider === "anthropic") assert.equal(r.data.output_config.format.type, "json_schema");
    if (provider === "xai" || provider === "openai") {
      assert.equal(r.data.store, false);
      assert.ok(r.data.text.format.strict);
      assert.match(r.url, /\/v1\/responses$/);
    }
  }
  await s.save({ provider: "openai", key: "private-token" });
  code = 401;
  reply = { error: "private-token" };
  const failed = await prepare(s);
  assert.equal(failed.method, "Source excerpt");
  assert.match(failed.warnings.join(" "), /API key/);
  assert.ok(!JSON.stringify(failed).includes("private-token"));
  code = 200;
  reply = { status: "failed" };
  assert.equal((await prepare(s)).method, "Source excerpt");
});

test("Ollama stays on a validated local address and rechecks model locality on each capture", async (t) => {
  const { settings: s } = context(t);
  let remote = false;
  let dropShow = false;
  let showCalls = 0;
  let chatCalls = 0;
  let switchDuringCheck = false;
  const server = createServer((req, res) => {
    const path = req.url;
    if (path === "/api/chat") chatCalls++;
    if (path === "/api/show") {
      showCalls++;
      if (switchDuringCheck) {
        void s
          .save({ provider: "local" })
          .then(() => res.end(JSON.stringify({ model_info: { family: "qwen" } })));
        return;
      }
      if (dropShow) {
        req.resume();
        req.once("end", () => res.destroy());
        return;
      }
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify(
        path === "/api/tags"
          ? {
              models: [
                { name: "qwen:small" },
                { name: "remote:cloud" },
                { name: "other", remote_host: "remote" },
              ],
            }
          : path === "/api/show"
            ? {
                model_info: { family: "qwen" },
                capabilities: ["completion"],
                ...(remote ? { remote_host: "remote" } : {}),
              }
            : { done: true, message: { content: JSON.stringify(card) } },
      ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const addresses = [
    { address: "127.0.0.2", family: 4 },
    { address: "127.0.0.1", family: 4 },
  ];
  t.mock.method(dns, "lookup", async () => addresses);
  const url = "http://localhost:" + addr.port;
  assert.deepEqual(await ollamaModels(url), ["qwen:small"]);
  assert.equal(privateAddress("100.64.0.1"), true);
  assert.equal(privateAddress("8.8.8.8"), false);
  for (const address of [url + "/api", url + "?secret", url + "#frag", "file:///tmp/test"])
    assert.throws(() => ollamaUrl(address));
  await s.save({ provider: "ollama", ollamaUrl: url, model: "qwen:small" });
  assert.equal((await prepare(s)).method, "Local Ollama · qwen:small");
  remote = true;
  assert.equal((await prepare(s)).method, "Source excerpt");
  switchDuringCheck = true;
  assert.match((await prepare(s)).warnings.join(" "), /settings changed/);
  assert.equal(chatCalls, 1);
  switchDuringCheck = false;
  // Either address can now accept the POST. Dropping the response must not replay it.
  addresses[0] = addresses[1];
  dropShow = true;
  const before = showCalls;
  await assert.rejects(checkModel(url, "qwen:small"), /Could not reach/);
  assert.equal(showCalls - before, 1);
});

test("media transfers may outlast a minute while progressing, and abort after a minute idle", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let body: ReadableStreamDefaultController<Uint8Array>;
  let signal: AbortSignal;
  intercept(t, (_url, init) => {
    signal = init.signal!;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
        },
      }),
    );
  });
  const url = "https://video.twimg.com/example";
  const moving = checkedFetch(url, true);
  for (let i = 0; i < 3; i++) {
    await flush();
    t.mock.timers.tick(50000);
    body!.enqueue(Uint8Array.of(i));
  }
  body!.close();
  assert.deepEqual((await moving).body, Buffer.from([0, 1, 2]));
  t.mock.timers.tick(60001);
  assert.equal(signal!.aborted, false);

  const stalled = assert.rejects(checkedFetch(url, true), { name: "AbortError" });
  await flush();
  t.mock.timers.tick(60001);
  await stalled;
});

test("ChatGPT PKCE, signed identity, consent, refresh, completed event and offline disconnect", async (t) => {
  const { settings: s, dir } = context(t);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "test-key";
  const client = "test-client",
    scope = "chatgpt.tokens.use.direct";
  let nonce = "",
    refreshed = false,
    signatureValid = true;
  intercept(t, async (url, init) => {
    if (url.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
    if (url.endsWith("/oauth/token")) {
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("resource"), "https://api.openai.com/v1");
      if (form.get("grant_type") === "refresh_token") {
        refreshed = true;
        return Response.json({ access_token: "renewed", scope, expires_in: 3600 });
      }
      assert.ok(form.get("code_verifier"));
      const token = await new SignJWT({
        nonce: signatureValid ? nonce : "wrong",
        email: "example@test.invalid",
      })
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setSubject("user")
        .setAudience(client)
        .setIssuer("https://auth.openai.com")
        .setIssuedAt()
        .setExpirationTime("3m")
        .sign(privateKey);
      return Response.json({
        id_token: token,
        refresh_token: "refresh",
        access_token: "initial",
        scope,
        expires_in: 1,
      });
    }
    if (url.endsWith("/responses")) {
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer renewed");
      const event = {
        type: "response.completed",
        response: { output: [{ content: [{ type: "output_text", text: JSON.stringify(card) }] }] },
      };
      return new Response(
        "data: " +
          JSON.stringify({ type: "response.output_text.delta", delta: "partial" }) +
          "\n\ndata: " +
          JSON.stringify(event) +
          "\n\ndata: [DONE]\n\n",
      );
    }
    throw Error("offline");
  });
  const login = async () => {
    const a = s.plan.start("", "session");
    const q = new URL(a.url).searchParams;
    nonce = q.get("nonce")!;
    assert.equal(q.get("code_challenge_method"), "S256");
    return s.plan.finish(
      new URLSearchParams({ state: a.state, code: "code", client_id: client }),
      (v) => v === "session",
    );
  };
  signatureValid = false;
  await assert.rejects(login());
  signatureValid = true;
  await login();
  assert.equal(s.plan.status().chatgptAccount, client);
  await assert.rejects(s.save({ provider: "chatgpt", model: "model", planAccount: client }));
  await s.save({
    provider: "chatgpt",
    model: "model",
    planAccount: client,
    backgroundConsent: true,
  });
  assert.equal((await prepare(s)).method, "ChatGPT plan · model");
  assert.ok(refreshed);
  assert.equal(await s.plan.disconnect(), false);
  const saved = JSON.parse(readFileSync(join(dir, "chatgpt-account.json"), "utf8"));
  assert.deepEqual(Object.keys(saved.profiles[client]).sort(), ["email", "subject"]);
  assert.equal(s.status().backgroundConsent, false);
});

test("public readers preserve caption, entities, carousel media, and share identity", async (t) => {
  const code = "Example";
  const ig = "https://www.instagram.com/p/" + code + "/";
  const share = "https://www.instagram.com/share/reel/AbC/";
  assert.equal(identify(share).identity, share);
  intercept(t, (url) => {
    if (url === share) return new Response(null, { status: 302, headers: { location: ig } });
    if (url === ig) return new Response("");
    if (url.includes("instagram.com")) {
      const data = {
        gql_data: {
          shortcode_media: {
            shortcode: code,
            owner: { username: "alice" },
            edge_media_to_caption: { edges: [{ node: { text: "Detailed caption" } }] },
            edge_sidecar_to_children: {
              edges: [
                {
                  node: {
                    id: "gallery_image_id",
                    display_url: "https://cdninstagram.com/image",
                    accessibility_caption: "Slide text",
                  },
                },
              ],
            },
          },
        },
      };
      return new Response(
        '<div class="Caption"><span class="CaptionUsername">alice</span>fallback<span class="CaptionComments">comment</span></div><script>' +
          JSON.stringify({ contextJSON: JSON.stringify(data) }) +
          "</script>",
      );
    }
    return Response.json({
      id_str: "123",
      text: "A &amp; B https://t.co/link",
      entities: { urls: [{ url: "https://t.co/link", expanded_url: "https://example.test/" }] },
      user: { screen_name: "author" },
      mediaDetails: [
        {
          type: "video",
          id_str: "1234567890123456789",
          video_info: {
            variants: [
              { content_type: "video/mp4", bitrate: 900000, url: "https://video.twimg.com/clip" },
            ],
          },
        },
      ],
    });
  });
  const igPost = await readPost(share, true);
  assert.equal(igPost.url, ig);
  assert.equal(igPost.author, "alice");
  assert.match(igPost.body, /Detailed caption/);
  assert.match(igPost.body, /Slide text/);
  assert.equal(igPost.assets?.length, 1);
  assert.equal(igPost.assets?.[0].id, "gallery_image_id");
  const x = await readPost(post.url, true);
  assert.equal(x.body, "A & B https://example.test/");
  assert.equal(x.video, true);
  assert.equal(x.assets?.[0].kind, "video");
  assert.equal(x.assets?.[0].id, "1234567890123456789");
  assert.equal(mediaHost(new URL("https://video.twimg.com/v")), true);
  assert.equal(mediaHost(new URL("https://example.test/v")), false);
});

test("model discovery uses only the selected provider’s key and returns summary choices without changing settings", async (t) => {
  const { settings } = context(t);
  await settings.save({ provider: "openai", key: "saved-fixture", model: "custom-model" });
  const before = readFileSync(settings.path, "utf8");
  let rejected = false;
  intercept(t, (url, init) => {
    const headers = new Headers(init.headers);
    assert.equal(init.redirect, "error");
    if (url.startsWith("https://api.openai.com/")) {
      assert.equal(headers.get("authorization"), "Bearer saved-fixture");
      return Response.json({
        data: ["gpt-6-luna", "gpt-6-luna", "gpt-image-1", "gpt-6.2-sol"].map((id) => ({ id })),
      });
    }
    if (url.startsWith("https://api.anthropic.com/")) {
      assert.equal(headers.get("x-api-key"), "different-fixture");
      assert.ok(!headers.has("authorization"));
      return rejected
        ? new Response("private detail", { status: 403 })
        : Response.json({ data: [{ id: "claude-haiku-5-5-20261101" }] });
    }
    if (url === "https://opencode.ai/inference/go/v1/usage") {
      assert.equal(headers.get("authorization"), "Bearer go-fixture");
      return rejected ? new Response("private", { status: 401 }) : Response.json({ limits: [] });
    }
    assert.equal(url, "https://opencode.ai/inference/go/v1/models");
    assert.ok(!headers.has("authorization"));
    return Response.json({
      data: [
        { id: "gpt-6-luna", type: "chat" },
        { id: "jev-1.14", type: "decision" },
      ],
    });
  });
  assert.deepEqual(await settings.catalog({ provider: "openai" }), {
    models: ["gpt-6-luna", "gpt-6.2-sol"],
    recommended: "gpt-6-luna",
    keyChecked: true,
  });
  assert.throws(() => settings.catalog({ provider: "anthropic" }), /key/);
  assert.throws(() => settings.catalog({ provider: "constructor", key: "ignored" }), /provider/);
  assert.equal(
    (await settings.catalog({ provider: "anthropic", key: "different-fixture" })).recommended,
    "claude-haiku-5-5-20261101",
  );
  rejected = true;
  await assert.rejects(
    settings.catalog({ provider: "anthropic", key: "different-fixture" }),
    /model-list permissions/,
  );
  await assert.rejects(
    settings.catalog({ provider: "opencode-go", key: "go-fixture" }),
    /rejected this API key/,
  );
  assert.deepEqual(await settings.catalog({ provider: "opencode-go" }), {
    models: ["jev-1.14"],
    recommended: "jev-1.14",
    keyChecked: false,
  });
  rejected = false;
  assert.deepEqual(await settings.catalog({ provider: "opencode-go", key: "go-fixture" }), {
    models: ["jev-1.14"],
    recommended: "jev-1.14",
    keyChecked: true,
  });
  assert.equal(readFileSync(settings.path, "utf8"), before);
});

test("every summary source offers three distinct suggestions and the selected built-in weights persist", async (t) => {
  const { settings: s } = context(t);
  const { suggestions, defaults, localChoices } = s.status();
  for (const [provider, choices] of Object.entries(suggestions)) {
    assert.ok(new Set(choices).size >= 3);
    assert.equal(choices[0], defaults[provider]);
  }
  assert.equal(localChoices.length, 3);
  for (const choice of localChoices) {
    await s.save({ provider: "local", model: choice.id });
    assert.equal(s.current().model, choice.id);
  }
  await assert.rejects(s.save({ provider: "local", model: "unrecognized" }), /built-in/);
  assert.equal(s.current().model, localChoices[2].id);
  await s.save({ provider: "local" });
  assert.equal(s.current().model, localChoices[2].id);
});
