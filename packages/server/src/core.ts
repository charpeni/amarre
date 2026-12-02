import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export const engine = resolve(process.env.AMARRE_ENGINE || join(root, ".engine"));

export const dataDirectory = resolve(process.env.AMARRE_DATA || join(root, ".amarre"));

export class AppError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const systemErrorCodes = new Set([
  "EACCES",
  "ENOENT",
  "ENOSPC",
  "EIO",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ABORT_ERR",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function failureCategory(error: unknown) {
  if (!(error instanceof Error)) return "unexpected error";
  if (error instanceof AppError) return "application error " + error.status;
  if ("code" in error && error.code === "ERR_SQLITE_ERROR") {
    const code = "errcode" in error && typeof error.errcode === "number" ? error.errcode : 0;
    return "SQLite error " + code;
  }
  // fetch often wraps a network error inside a TypeError. Only report known codes.
  for (const cause of [error, error.cause])
    if (
      cause instanceof Error &&
      "code" in cause &&
      typeof cause.code === "string" &&
      systemErrorCodes.has(cause.code)
    )
      return cause.code;
  if (error instanceof SyntaxError) return "invalid data";
  if (error.name === "TimeoutError") return "timeout";
  if (error.name === "AbortError") return "operation aborted";
  if (error instanceof TypeError) return "type error";
  if (error instanceof RangeError) return "range error";
  if (error instanceof ReferenceError) return "reference error";
  return "unexpected error";
}

// Only call with a registered route pattern or a fixed operation name.
export function logFailure(operation: string, error: unknown) {
  console.error(operation + " (" + failureCategory(error) + ")");
}

// Third-party JSON is checked at the point where each value is consumed.
export type JsonObject = Record<string, any>;

export function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function identifier() {
  return randomUUID().replaceAll("-", "");
}

export function hash(raw: string) {
  return createHash("sha256").update(raw).digest();
}

export function equal(a: unknown, b: string) {
  return typeof a === "string" && timingSafeEqual(hash(a), hash(b));
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function privateFile(path: string, value: string) {
  const temporary = path + "." + identifier() + ".tmp";
  try {
    writeFileSync(temporary, value, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function writeJson(path: string, value: unknown) {
  privateFile(path, JSON.stringify(value));
}

export async function bytes(
  response: Response,
  limit: number,
  progress?: () => void,
): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value.length) continue;
      progress?.();
      size += value.length;
      if (size > limit) throw new AppError("Response exceeds the size limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

export async function requestText(
  url: string,
  init: RequestInit = {},
  limit = 262144,
  timeout = 60000,
) {
  const response = await fetch(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new AppError("Request was declined.", response.status);
  }
  return (await bytes(response, limit)).toString("utf8");
}

// Serialize read-modify-write operations that span asynchronous provider calls.
export class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.catch(() => {});
    return next;
  }
}
