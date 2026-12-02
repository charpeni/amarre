import { createReadStream, readFileSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { resolve, join, extname, sep } from "node:path";
import type { Context } from "hono";
import { AppError, root } from "./core.js";

const dist = join(root, "packages/webapp/dist");

export const pages = ["/", "/index.html", "/Amarre.html", "/setup.html", "/settings", "/pair.html"];

export const pairingAssets = [
  "/pair.js",
  "/painting.js",
  "/storage.js",
  "/access.css",
  "/assets/mark.svg",
  "/assets/wordmark.css",
  "/assets/favicon.svg",
  "/assets/water-garden.webp",
  "/assets/source-sans-3-latin-wght-normal.woff2",
  "/assets/spectral-latin-400-normal.woff2",
];

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".gz": "application/gzip",
  ".zip": "application/zip",
  ".md": "text/plain; charset=utf-8",
};

export function appPage(c: Context, name: "index" | "setup", state: unknown) {
  const template = readFileSync(join(dist, name + ".html"), "utf8");
  // Text from saved posts must remain inert even if it contains a closing script tag.
  const json = JSON.stringify(state).replaceAll("<", "\\u003c");
  return c.html(
    template.replace(
      "<!--initial-state-->",
      () => '<script type="application/json" id="initial-state">' + json + "</script>",
    ),
  );
}

function file(c: Context, path: string) {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new AppError("File not found.", 404);
  const extension = extname(path);
  if ([".woff2", ".webp", ".png", ".svg", ".css", ".js"].includes(extension)) {
    // Revalidate protected assets through the same pairing middleware on every reuse.
    const etag = 'W/"' + stat.size.toString(16) + "-" + stat.mtimeMs.toString(16) + '"';
    c.header("cache-control", "private, no-cache");
    c.header("etag", etag);
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
  }
  c.header("content-type", mime[extension] ?? "application/octet-stream");
  c.header("content-length", String(stat.size));
  if (c.req.method === "HEAD") return c.body(null);
  return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>);
}

export function asset(c: Context, path = c.req.path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    throw new AppError("Invalid file path.");
  }
  const filename = resolve(dist, "." + decoded);
  if (!filename.startsWith(dist + sep) || decoded.includes("\0"))
    throw new AppError("File not found.", 404);
  return file(c, filename);
}

export function about(c: Context) {
  const site = (process.env.AMARRE_SITE_URL?.trim() || "https://amarre.link").replace(/\/+$/, "");
  const target = c.req.path.slice(6).replace(/^\/+/, "");
  c.header("referrer-policy", "no-referrer");
  if (target === "amarre-source.tar.gz" || target === "downloads/amarre-source.tar.gz")
    return c.redirect("https://github.com/charpeni/amarre", 302);
  return c.redirect(site + "/" + target, 302);
}
