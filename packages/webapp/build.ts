import { copyReleaseFile, sourceFiles } from "../tooling/release-files.ts";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const output = join(root, "dist");
const staging = await mkdtemp(join(tmpdir(), "amarre-web-"));
try {
  const compiler = fileURLToPath(import.meta.resolve("typescript/bin/tsc"));
  execFileSync(process.execPath, [compiler, "-p", "tsconfig.json", "--outDir", staging], {
    cwd: root,
    stdio: "inherit",
  });
  // A reload needs only one script for its first view, even on a high-latency LAN or VPN.
  await build({
    entryPoints: [join(root, "src/app.ts"), join(root, "src/setup.ts")],
    outdir: staging,
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
  });
  const prefix = "packages/webapp/public/";
  for (const path of sourceFiles.filter((p) => p.startsWith(prefix)))
    copyReleaseFile(path, join(staging, path.slice(prefix.length)));
  await mkdir(output, { recursive: true });
  await cp(staging, output, { recursive: true });

  // The release packager also writes the downloadable Obsidian plugin under dist/integrations.
  const generated = new Set(await readdir(staging, { recursive: true }));
  for (const path of await readdir(output, { recursive: true })) {
    if (generated.has(path) || path === "integrations" || path.startsWith("integrations" + sep))
      continue;
    await rm(join(output, path), { recursive: true, force: true });
  }
} finally {
  await rm(staging, { recursive: true, force: true });
}
