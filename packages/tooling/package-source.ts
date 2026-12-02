import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyReleaseFile, releaseFile, root, sourceFiles } from "./release-files.ts";
import { zipSync, type Zippable } from "fflate";

const web = join(root, "packages/webapp/dist"),
  integrations = join(web, "integrations"),
  artifacts = join(root, "artifacts");
const sourceName = "amarre-source.tar.gz",
  pluginName = "amarre-sync.zip";
const webPrefix = "packages/webapp/dist/";
const integrationsFiles = [sourceName, pluginName].map(
  (name) => webPrefix + "integrations/" + name,
);

function builtFiles(pkg: string) {
  const base = "packages/" + pkg + "/";
  return sourceFiles
    .filter((p) => p.startsWith(base + "src/") && /\.(c?ts)$/.test(p) && !p.endsWith(".d.ts"))
    .map((p) =>
      p
        .replace(base + "src/", base + "dist/")
        .replace(/\.cts$/, ".cjs")
        .replace(/\.ts$/, ".js"),
    );
}

const webFiles = [
  ...builtFiles("webapp"),
  ...sourceFiles
    .filter((p) => p.startsWith("packages/webapp/public/"))
    .map((p) => p.replace("packages/webapp/public/", webPrefix)),
  ...integrationsFiles,
];

function archive(path: string, entries: [string, string][]) {
  const data: Zippable = {};
  for (const [name, file] of entries)
    data[name] = [readFileSync(file), { os: 3, attrs: (statSync(file).mode & 0xffff) * 65536 }];
  mkdirSync(dirname(path), { recursive: true });
  const tmp = mkdtempSync(join(dirname(path), ".archive-"));
  try {
    const out = join(tmp, "release");
    writeFileSync(out, zipSync(data));
    renameSync(out, path);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function source() {
  mkdirSync(integrations, { recursive: true });
  const temp = mkdtempSync(join(tmpdir(), "amarre-source-")),
    staging = mkdtempSync(join(integrations, ".source-"));
  try {
    for (const path of sourceFiles) copyReleaseFile(path, join(temp, "amarre", path));
    execFileSync("tar", ["-czf", join(staging, sourceName), "-C", temp, "amarre"]);
    renameSync(join(staging, sourceName), join(integrations, sourceName));
  } finally {
    rmSync(temp, { recursive: true, force: true });
    rmSync(staging, { recursive: true, force: true });
  }
}

const cliName = "amarre.tgz";

function cli() {
  mkdirSync(artifacts, { recursive: true });
  const temp = mkdtempSync(join(artifacts, ".cli-"));
  try {
    const pkg = join(temp, "package");
    mkdirSync(pkg);
    for (const path of [
      ...builtFiles("server"),
      ...webFiles,
      ...builtFiles("ocr"),
      ...sourceFiles.filter((p) => p.startsWith("licenses/")),
      "LICENSE",
      "THIRD_PARTY.md",
      "README.md",
    ])
      copyReleaseFile(path, join(pkg, path));
    const manifest = (dir: string) =>
      JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const { name, version, license, engines, homepage, repository } = manifest(".");
    const release = {
      name,
      version,
      license,
      engines,
      homepage,
      repository,
      type: "module",
      description: "A personal field guide for things you want to remember from Instagram and X.",
      bin: { amarre: "./packages/server/dist/cli.js" },
      dependencies: {
        ...manifest("packages/server").dependencies,
        ...manifest("packages/ocr").dependencies,
      },
    };
    writeFileSync(join(pkg, "package.json"), JSON.stringify(release, null, 2));
    chmodSync(join(pkg, "packages/server/dist/cli.js"), 0o755);
    execFileSync("tar", ["-czf", join(temp, cliName), "-C", temp, "package"]);
    renameSync(join(temp, cliName), join(artifacts, cliName));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

for (const target of process.argv.slice(2)) {
  switch (target) {
    case "source":
      source();
      break;
    case "plugin":
      archive(join(integrations, pluginName), [
        ["amarre-sync/main.js", join(root, "packages/obsidian/dist/main.js")],
        ["amarre-sync/manifest.json", join(root, "packages/obsidian/manifest.json")],
        ["amarre-sync/LICENSE", join(root, "LICENSE")],
      ]);
      break;
    case "cli":
      cli();
      break;
    case "portable":
      archive(join(artifacts, "Amarre local.zip"), [
        ["Amarre.html", join(artifacts, "Amarre.html")],
        ...[...sourceFiles, ...webFiles].map((p): [string, string] => [p, releaseFile(p)]),
      ]);
      break;
    default:
      throw new Error("Unknown release target " + target);
  }
}
