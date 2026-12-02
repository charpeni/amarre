import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  createReadStream,
  mkdirSync,
  statSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { AppError, engine } from "./core.js";

export const execute = promisify(execFile);

export const defaultLocalModel = "qwen2.5-1.5b-instruct";

const weights = {
  [defaultLocalModel]: [
    {
      file: "summary.gguf",
      repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/91cad51170dc346986eccefdc2dd33a9da36ead9/qwen2.5-1.5b-instruct-q4_k_m.gguf",
      size: 1117320736,
      hash: "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e",
    },
  ],
  "qwen2.5-7b-instruct": [
    {
      file: "qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf",
      repo: "Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/bb5d59e06d9551d752d08b292a50eb208b07ab1f/qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf",
      size: 3993201344,
      hash: "dfce12e3862a5283ccfb88221b48480e58745165de856439950d0f22590580db",
    },
    {
      file: "qwen2.5-7b-instruct-q4_k_m-00002-of-00002.gguf",
      repo: "Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/bb5d59e06d9551d752d08b292a50eb208b07ab1f/qwen2.5-7b-instruct-q4_k_m-00002-of-00002.gguf",
      size: 689872288,
      hash: "539cf93f78e887edea1c04e2d7d8cdaca9d01dae9c9025bcb8accbe29df3d72a",
    },
  ],
  "qwen2.5-14b-instruct": [
    {
      file: "qwen2.5-14b-instruct-q4_k_m-00001-of-00003.gguf",
      repo: "Qwen/Qwen2.5-14B-Instruct-GGUF/resolve/b466e1f8c07172155743e8e1307507d8a4f91fbd/qwen2.5-14b-instruct-q4_k_m-00001-of-00003.gguf",
      size: 3991999872,
      hash: "a09ea5e7b1eafb1b30b241726c3cc3c905c96f14ad41e246ffa5f44e53904f68",
    },
    {
      file: "qwen2.5-14b-instruct-q4_k_m-00002-of-00003.gguf",
      repo: "Qwen/Qwen2.5-14B-Instruct-GGUF/resolve/b466e1f8c07172155743e8e1307507d8a4f91fbd/qwen2.5-14b-instruct-q4_k_m-00002-of-00003.gguf",
      size: 3989373504,
      hash: "21b9457d079680d284e90ef69607c4b2d8ef64a09d4729cb7b5e1357bdba41ae",
    },
    {
      file: "qwen2.5-14b-instruct-q4_k_m-00003-of-00003.gguf",
      repo: "Qwen/Qwen2.5-14B-Instruct-GGUF/resolve/b466e1f8c07172155743e8e1307507d8a4f91fbd/qwen2.5-14b-instruct-q4_k_m-00003-of-00003.gguf",
      size: 1006737120,
      hash: "c8d37006760a387a35216e070e6664d7da927f10be8eb870fef2e3d4833d9976",
    },
  ],
  speech: [
    {
      file: "whisper.bin",
      repo: "ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
      size: 147951465,
      hash: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    },
  ],
} as const;

export const localModelNames = {
  [defaultLocalModel]: "Qwen2.5 1.5B",
  "qwen2.5-7b-instruct": "Qwen2.5 7B",
  "qwen2.5-14b-instruct": "Qwen2.5 14B",
};

export function localModel(value: unknown): keyof typeof localModelNames {
  if (value === "" || value == null) return defaultLocalModel;
  if (typeof value !== "string" || !Object.hasOwn(localModelNames, value))
    throw new AppError("Choose a built-in Qwen model.");
  return value as keyof typeof localModelNames;
}

export const localChoices = Object.entries(localModelNames).map(([id, name]) => ({
  id,
  name,
  sizeGB: (weights[localModel(id)].reduce((sum, file) => sum + file.size, 0) / 1e9).toFixed(2),
}));

type Kind = keyof typeof weights;

const folder = join(engine, "models");

function kindOf(value: unknown): Kind {
  if (value === "summary") return defaultLocalModel;
  if (value === "speech") return "speech";
  if (!value) throw new AppError("Choose a model to download.");
  return localModel(value);
}

export function installed(kind: Kind | "summary") {
  const id = kindOf(kind),
    files = weights[id];
  if (
    !files.every((spec) => {
      const file = statSync(join(folder, spec.file), { throwIfNoEntry: false });
      return file?.isFile() && file.size === spec.size;
    })
  )
    throw new AppError(
      "Download " +
        (id === "speech" ? "Whisper" : localModelNames[id]) +
        " in Summary settings, then retry this post.",
    );
  return join(folder, files[0].file);
}

async function download(kind: Kind) {
  for (const spec of weights[kind])
    await fetchModel(folder, spec, "https://huggingface.co/" + spec.repo + "?download=true");
}

export async function fetchModel(
  directory: string,
  spec: { file: string; size: number; hash: string },
  url: string,
) {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, spec.file),
    part = path + ".part";
  // Separate lock databases let the two downloads run independently. The OS
  // releases the transaction on process exit, including interrupted CLI runs.
  const lock = new DatabaseSync(path + ".download-lock");
  try {
    for (;;) {
      try {
        lock.exec("BEGIN EXCLUSIVE");
        break;
      } catch (e) {
        if (!(e instanceof Error) || !("errcode" in e) || e.errcode !== 5) throw e;
        await wait(500);
      }
    }
    if (statSync(path, { throwIfNoEntry: false })?.size === spec.size) return;
    if ((statSync(part, { throwIfNoEntry: false })?.size ?? 0) > spec.size) unlinkSync(part);
    if (statSync(part, { throwIfNoEntry: false })?.size !== spec.size) {
      const args = [
        "-fsSL",
        "--retry",
        "2",
        "--connect-timeout",
        "20",
        "--speed-limit",
        "1024",
        "--speed-time",
        "120",
        "-o",
        part,
      ];
      try {
        await execute("curl", [...args, "-C", "-", url]);
      } catch (e) {
        if (!(e instanceof Error) || !("code" in e) || ![33, 36].includes(Number(e.code))) throw e;
        await execute("curl", [...args, url]);
      }
    }
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(part)) hash.update(chunk);
    if (statSync(part).size !== spec.size || hash.digest("hex") !== spec.hash) {
      unlinkSync(part);
      throw new AppError("The model download did not match the published file.");
    }
    renameSync(part, path);
  } finally {
    lock.close();
  }
}

export class Models {
  private jobs = new Map<Kind, string>();

  status() {
    const summaryRuntime = findBinary("llama-cli");
    const speechRuntime = findBinary("whisper-cli");
    const state = (k: Kind) => {
      const runtime = k === "speech" ? speechRuntime : summaryRuntime;
      try {
        installed(k);
        return runtime ? "installed" : "weights-only";
      } catch {
        return runtime ? (this.jobs.get(k) ?? "missing") : "needs-runtime";
      }
    };
    return {
      ...Object.fromEntries(localChoices.map(({ id }) => [id, state(localModel(id))])),
      summary: state(defaultLocalModel),
      speech: state("speech"),
    } as Record<string, string>;
  }

  install(value: unknown) {
    const k = kindOf(value);
    const state = this.status()[k];
    if (state === "needs-runtime" || state === "weights-only")
      throw new AppError(
        "Install " +
          (k === "speech" ? "whisper-cli" : "llama-cli") +
          " on the Amarre host before downloading this model.",
      );
    if (state !== "installed" && state !== "downloading") {
      this.jobs.set(k, "downloading");
      void download(k).then(
        () => this.jobs.delete(k),
        () => this.jobs.set(k, "failed"),
      );
    }
    return this.status();
  }
}

function findBinary(name: string) {
  const filename = process.platform === "win32" ? name + ".exe" : name;
  const directories = [
    join(engine, "bin"),
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
  ];
  for (const dir of directories) {
    const path = join(dir, filename);
    try {
      if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Another PATH entry may still provide the executable.
    }
  }
}

export function binary(name: string) {
  return findBinary(name) ?? name;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    for (const k of process.argv[2] === "all" ? ["summary", "speech"] : [process.argv[2]])
      await download(kindOf(k));
  } catch {
    console.error("Model download failed. Retry to resume it.");
    process.exitCode = 1;
  }
}
