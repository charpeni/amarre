import { once } from "node:events";
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { detectLocalTools, isLoopbackAddress } from "./local-tools.js";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { routePath } from "hono/route";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getRequestListener, type HttpBindings } from "@hono/node-server";
import { AppError, dataDirectory, equal, logFailure, object, type JsonObject } from "./core.js";
import { requestDb, StorageBusy } from "./access.js";
import { Collection } from "./collection.js";
import { collectionCommand } from "./collection-cli.js";
import { exportCollection, importCollection, webImportLimit } from "./collection-transfer.js";
import { Settings } from "./providers.js";
import { makeEntry } from "./analysis.js";
import { readPost } from "./reader.js";
import { ollamaModels } from "./ollama.js";
import { about, appPage, asset, pages, pairingAssets } from "./web-assets.js";

type Env = { Bindings: HttpBindings; Variables: { body: JsonObject; guard?: () => void } };

type RequestContext = Context<Env>;

// A lock can outlast a device grant. Recheck access on every database attempt.
function store<T>(c: RequestContext, action: () => T) {
  return requestDb(() => {
    c.var.guard?.();
    return action();
  });
}

function guard(check: (c: RequestContext) => void): MiddlewareHandler<Env> {
  return async (c, next) => {
    const verify = () => check(c);
    await requestDb(verify);
    c.set("guard", verify);
    await next();
  };
}

function session(c: RequestContext) {
  return getCookie(c, "amarre_session") ?? "";
}

function bearer(c: RequestContext) {
  const value = c.req.header("authorization");
  return value?.startsWith("Bearer ") ? value.slice(7) : undefined;
}

function pairedBrowser(c: RequestContext, token: string) {
  setCookie(c, "amarre_session", token, {
    path: "/",
    maxAge: 15552000,
    httpOnly: true,
    sameSite: "Strict",
    secure: c.req.header("origin")?.startsWith("https://"),
  });
  return c.json({ paired: true });
}

const jsonBody: MiddlewareHandler<Env> = async (c, next) => {
  if (c.req.header("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new AppError("Set the request body to JSON.", 415);
  const limit =
    c.req.path === "/api/collection/import"
      ? webImportLimit
      : c.req.path === "/api/obsidian"
        ? 512000
        : c.req.path === "/api/read-post"
          ? 4096
          : 120000;
  // Node's HTTP parser frames the stream at Content-Length. Chunked bodies are not accepted.
  const length = Number(c.req.header("content-length"));
  if (length > webImportLimit && c.req.path === "/api/collection/import")
    throw new AppError("For files larger than 32 MiB, use amarre import on the host.", 413);
  if (!Number.isInteger(length) || length <= 0 || length > limit)
    throw new AppError("Invalid request length.");
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    throw new AppError("Send a JSON object.");
  }
  if (!object(data)) throw new AppError("Send a JSON object.");
  c.set("body", data);
  await next();
};

export function application(directory = dataDirectory, processEntry = makeEntry) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const settings = new Settings(directory);
  const collection = new Collection(
    directory,
    (url, text, stage, savedEvidence) =>
      processEntry(url, text, stage, settings, readPost, savedEvidence),
    () => settings.configured(),
  );
  const access = collection.access;
  const app = new Hono<Env>({ getPath: (req) => new URL(req.url).pathname });
  let readers = 0;

  function authorized(c: RequestContext) {
    const token = bearer(c);
    return token === undefined ? access.browser(session(c)) : access.bearer(token);
  }

  const owner = guard((c) => {
    if (!access.browser(session(c), true))
      throw new AppError("Pair this browser with the host code to use this feature.", 403);
  });
  const capture = async (c: RequestContext) =>
    c.json(
      await store(c, () =>
        collection.capture(
          c.var.body.url,
          c.req.path === "/api/collect" ? c.var.body.batch : undefined,
        ),
      ),
      202,
    );
  app.use("*", async (c, next) => {
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
    const method = c.req.method;
    if (method === "POST") {
      const origin = c.req.header("origin"),
        host = c.req.header("host");
      if (origin && origin !== "http://" + host && origin !== "https://" + host)
        throw new AppError("Open Amarre on the local server.", 403);
    } else if (method !== "GET" && method !== "HEAD")
      throw new AppError("Method unavailable.", 405);
    await next();
  });
  app.onError((error, c) => {
    if (error instanceof StorageBusy) c.header("retry-after", "1");
    if (!(error instanceof AppError) || error instanceof StorageBusy)
      logFailure("Request " + routePath(c), error);
    return c.json(
      {
        error:
          error instanceof AppError ? error.message : "Amarre could not complete this request.",
      },
      error instanceof AppError ? (error.status as ContentfulStatusCode) : 500,
    );
  });

  async function summarySettings(c: RequestContext) {
    const listener = server.address();
    const localOwner =
      listener &&
      typeof listener !== "string" &&
      isLoopbackAddress(listener.address) &&
      isLoopbackAddress(c.env.incoming.socket.remoteAddress) &&
      (await store(c, () => access.browser(session(c), true)));
    return { ...settings.status(), detectedTools: localOwner ? await detectLocalTools() : [] };
  }

  app.on("GET", pages, async (c) => {
    const page = await requestDb(() => {
      if (!authorized(c)) return "pair";
      return c.req.path === "/settings" || !settings.configured() ? "setup" : "index";
    });
    if (page === "pair") return asset(c, "/pair.html");
    if (c.req.method === "HEAD")
      return c.body(null, 200, { "content-type": "text/html; charset=utf-8" });
    try {
      const state =
        page === "setup"
          ? await summarySettings(c)
          : await requestDb(() => (authorized(c) ? collection.snapshot(null, false, true) : null));
      if (state === null || !(await requestDb(() => authorized(c)))) return asset(c, "/pair.html");
      return appPage(c, page, state);
    } catch (error) {
      // Keep the normal API retry and visible error state if initial data is unavailable.
      logFailure("Load initial app state", error);
      return (await requestDb(() => authorized(c)))
        ? asset(c, "/" + page + ".html")
        : asset(c, "/pair.html");
    }
  });
  app.on("GET", pairingAssets, (c) => asset(c));
  app.get("/healthz", (c, next) => {
    const ip = c.env.incoming.socket.remoteAddress ?? "";
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(ip)) return next();
    return c.body(null, collection.databaseOk ? 204 : 503);
  });
  app.post("/api/pair", jsonBody, async (c) => {
    const data = c.var.body;
    const platform = ["iPhone", "iPad", "Android", "Windows", "Mac", "Linux"].find((s) =>
      c.req.header("user-agent")?.includes(s),
    );
    const token = await requestDb(() => {
      if (!access.pair(data.code, c.env.incoming.socket.remoteAddress ?? ""))
        throw new AppError("Check the pairing code on the host and try again.", 403);
      return data.browser === true
        ? access.session(platform ? platform + " browser" : "Paired browser")
        : access.issue(data.device ?? "Paired integration");
    });
    return data.browser === true ? pairedBrowser(c, token) : c.json({ token });
  });
  app.post(
    "/inbox/*",
    guard((c) => {
      if (!equal(c.req.path.slice("/inbox/".length), access.key("inbox")))
        throw new AppError("Invalid inbox address.", 403);
    }),
    jsonBody,
    capture,
  );
  app.get("/auth/callback", async (c) => {
    const state = getCookie(c, "amarre_oauth");
    const query = new URL(c.req.url).searchParams;
    if (!state || c.req.header("host") !== "127.0.0.1:1455" || !equal(query.get("state"), state))
      throw new AppError("Start ChatGPT sign-in from Amarre.", 403);
    if (c.req.method === "HEAD") throw new AppError("Use GET for the sign-in callback.", 405);
    await settings.plan.finish(query, (s) => requestDb(() => access.browser(s)));
    c.header("referrer-policy", "no-referrer");
    deleteCookie(c, "amarre_oauth", { path: "/auth/callback", httpOnly: true, sameSite: "Lax" });
    return c.html(
      '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/access.css"><title>ChatGPT connected</title><main class="access"><div class="sheet"><h1>ChatGPT connected</h1><p>Choose a model and confirm background summaries in Amarre.</p><a href="/settings">Return to Amarre</a></div></main>',
    );
  });

  app.get("/api/devices", owner, async (c) =>
    c.json({ devices: await store(c, () => access.devices(session(c))) }),
  );
  app.get("/api/collection/export", owner, async (c) => {
    const archive = await store(c, () => exportCollection(collection.db));
    c.header("Content-Disposition", 'attachment; filename="amarre-collection.json"');
    return c.json(archive);
  });
  app.post("/api/collection/import", owner, jsonBody, async (c) =>
    c.json(await store(c, () => importCollection(collection.db, c.var.body))),
  );
  const paired = new Hono<Env>();
  paired.use(
    "*",
    guard((c) => {
      if (!authorized(c)) throw new AppError("Pair this device first.", 401);
    }),
  );
  paired.post("*", jsonBody);
  paired.get("/api/session", (c) => c.json({ paired: true }));
  paired.post("/api/session", async (c) => {
    const token = bearer(c);
    return pairedBrowser(
      c,
      token === undefined
        ? session(c)
        : await store(c, () => access.session("Paired browser", token)),
    );
  });
  paired.post("/api/unpair", async (c) => {
    await store(c, () => access.forget(session(c)));
    deleteCookie(c, "amarre_session", { path: "/", httpOnly: true, sameSite: "Strict" });
    return c.json({ paired: false });
  });
  paired.post("/api/devices/revoke", owner, async (c) => {
    await store(c, () => access.revoke(c.var.body.id));
    return c.json({ updated: true });
  });
  paired.post("/api/devices/rotate", owner, async (c) => {
    await store(c, () => access.rotate(c.var.body.secret));
    return c.json({ updated: true });
  });
  paired.get("/api/phone", async (c) =>
    c.json({ path: "/inbox/" + (await store(c, () => access.key("inbox"))) }),
  );
  paired.get("/api/field", async (c) =>
    c.json(
      await store(c, () =>
        collection.snapshot(
          c.req.query("since") ?? null,
          c.req.query("delta") === "1",
          c.req.query("brief") === "1",
        ),
      ),
    ),
  );
  paired.get("/api/field/:id", async (c) => {
    const entry = await store(
      c,
      () => collection.snapshot(null, false, false, c.req.param("id")).entries?.[0],
    );
    if (!entry) throw new AppError("This entry is no longer available.", 404);
    return c.json(entry);
  });
  paired.post("/api/search", async (c) =>
    c.json(await store(c, () => collection.searchEvidence(c.var.body.query))),
  );
  paired.get("/api/trash", owner, async (c) =>
    c.json(await store(c, () => collection.trashList())),
  );
  paired.post("/api/trash", owner, async (c) =>
    c.json(await store(c, () => collection.moveToTrash(c.var.body))),
  );
  paired.post("/api/trash/change", owner, async (c) =>
    c.json(await store(c, () => collection.changeTrash(c.var.body))),
  );
  paired.post("/api/collect", capture);
  paired.get("/api/obsidian", async (c) =>
    c.json({ entries: await store(c, () => collection.documents()) }),
  );
  paired.post("/api/obsidian", async (c) =>
    c.json(await store(c, () => collection.update(c.var.body))),
  );
  paired.post("/api/topics", async (c) => {
    await store(c, () => collection.topics(c.var.body.id, c.var.body.topics));
    return c.json({ message: "Topics updated" });
  });
  paired.post("/api/retry", async (c) => {
    await store(c, () => collection.retry(c.var.body));
    return c.json({ message: "Queued" }, 202);
  });
  paired.post("/api/read-post", async (c) => {
    if (readers >= 5) throw new AppError("The reader is busy. Please retry in a moment.", 503);
    readers++;
    try {
      return c.json(await readPost(c.var.body.url));
    } finally {
      readers--;
    }
  });
  paired.get("/api/summary-settings", async (c) => c.json(await summarySettings(c)));
  paired.on("POST", ["/api/setup", "/api/summary-settings"], async (c) => {
    const config = await settings.save(c.var.body, c.req.path === "/api/setup");
    collection.wake();
    return c.json(config);
  });
  paired.post("/api/provider/models", async (c) => c.json(await settings.catalog(c.var.body)));
  paired.get("/api/chatgpt/models", async (c) => c.json({ models: await settings.plan.models() }));
  paired.post("/api/chatgpt/connect", async (c) => {
    if (c.req.header("host") !== "127.0.0.1:1455")
      throw new AppError("Open Amarre through the loopback connection shown in setup.");
    if (!(await store(c, () => access.browser(session(c)))))
      throw new AppError("Pair this browser to connect ChatGPT.", 401);
    const sign = settings.plan.start(c.var.body.account || "", session(c));
    setCookie(c, "amarre_oauth", sign.state, {
      path: "/auth/callback",
      httpOnly: true,
      sameSite: "Lax",
      maxAge: 600,
    });
    return c.json({ url: sign.url });
  });
  paired.post("/api/chatgpt/disconnect", async (c) =>
    c.json({ connected: false, revoked: await settings.plan.disconnect() }),
  );
  paired.post("/api/local-models/install", (c) =>
    c.json(settings.models.install(c.var.body.kind), 202),
  );
  paired.post("/api/ollama/models", async (c) =>
    c.json({ models: await ollamaModels(c.var.body.ollamaUrl) }),
  );

  paired.get("/api/*", (c) => c.notFound());
  paired.on("GET", ["/about", "/about/*"], about);
  paired.get("*", (c) => asset(c));
  app.route("/", paired);
  app.notFound((c) => c.json({ error: "Unknown endpoint." }, 404));

  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 10000 },
    getRequestListener(app.fetch, { overrideGlobalObjects: false }),
  );
  server.on("listening", () => collection.wake());
  server.on("close", () => collection.stop());
  return { server, collection, settings };
}

export async function startServer() {
  try {
    const command = process.argv[2];
    if (command === "export" || command === "import")
      return collectionCommand(command, process.argv.slice(3));
    const { values } = parseArgs({
      options: {
        bind: { type: "string", default: process.env.AMARRE_BIND || "127.0.0.1" },
        port: { type: "string", default: process.env.AMARRE_PORT || "8765" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(
        "Usage: amarre [--bind ADDRESS] [--port PORT]\n       amarre export FILE.json\n       amarre import FILE.json\nDefaults to 127.0.0.1:8765. Choose your LAN or VPN address for other devices.",
      );
      return;
    }
    const bind = values.bind!.trim(),
      port = Number(values.port);
    if (!bind || !/^\d+$/.test(values.port!) || !Number.isInteger(port) || port > 65535)
      throw new Error("Provide a nonempty bind address and a port between 0 and 65535.");
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    // Collection startup recovers queued work. Enforce one running worker per data directory.
    const lock = new DatabaseSync(join(dataDirectory, ".instance.sqlite3"));
    try {
      lock.exec("BEGIN EXCLUSIVE");
    } catch (error) {
      lock.close();
      if (error instanceof Error && "errcode" in error && error.errcode === 5)
        throw new Error(
          "Another Amarre process is using this collection. Open the running instance or stop it first.",
        );
      throw error;
    }
    try {
      const app = application();
      try {
        app.collection.access.syncPairingFile();
        app.server.listen(port, bind);
        await once(app.server, "listening");
      } catch (error) {
        app.collection.stop();
        app.collection.db.close();
        throw error;
      }
      app.server.once("close", () => lock.close());
      const address = app.server.address();
      const portNumber = typeof address === "object" ? address!.port : port;
      if (bind === "0.0.0.0" || bind === "::") {
        console.log(
          "Amarre listening on all interfaces, port " +
            portNumber +
            ". Open it using the host’s private LAN or VPN address.",
        );
      } else {
        const host = bind.includes(":") ? "[" + bind + "]" : bind;
        console.log("Amarre listening at http://" + host + ":" + portNumber + "/");
      }
      console.log("Pair your browser using the code in " + join(dataDirectory, "pairing_code"));
    } catch (error) {
      lock.close();
      throw error;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Could not start Amarre.");
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await startServer();
