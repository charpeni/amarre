import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { root, sourceFiles } from "./release-files.ts";

test("the npm package and its corresponding source exclude unlisted workspace files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-release-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of sourceFiles) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(root, path), target);
  }
  const write = (path: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), "fixture");
  };
  const dependencyDir = "packages/tooling/node_modules";
  symlinkSync(join(root, dependencyDir), join(dir, dependencyDir), "junction");
  for (const path of sourceFiles) {
    if (/^packages\/(server|ocr|webapp)\/src\/.*\.c?ts$/.test(path)) {
      write(
        path
          .replace("/src/", "/dist/")
          .replace(/\.cts$/, ".cjs")
          .replace(/\.ts$/, ".js"),
      );
    }
    if (path.startsWith("packages/webapp/public/")) write(path.replace("/public/", "/dist/"));
  }
  write("packages/obsidian/dist/main.js");
  for (const path of [
    "packages/tooling/logs/private.log",
    "packages/server/src/collection.sqlite3",
    "packages/webapp/public/credentials.json",
    "packages/webapp/dist/integrations/old.zip",
    "packages/ocr/dist/.env",
    "packages/server/dist/stale.js",
    "licenses/backup.txt",
  ])
    write(path);
  execFileSync(
    process.execPath,
    ["packages/tooling/package-source.ts", "plugin", "source", "cli"],
    { cwd: dir },
  );
  const tar = join(dir, "artifacts/amarre.tgz");
  const members = execFileSync("tar", ["-tzf", tar], { encoding: "utf8" });
  assert.match(members, /package\/packages\/server\/dist\/cli\.js/);
  assert.doesNotMatch(
    members,
    /private\.log|collection\.sqlite3|credentials\.json|old\.zip|\/\.env|stale\.js|backup\.txt/,
  );
  const nested = execFileSync(
    "tar",
    ["-xOzf", tar, "package/packages/webapp/dist/integrations/amarre-source.tar.gz"],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const source = execFileSync("tar", ["-tzf", "-"], { input: nested, encoding: "utf8" })
    .trim()
    .split("\n");
  assert.deepEqual(
    source
      .filter((path) => !path.endsWith("/"))
      .map((path) => path.slice("amarre/".length))
      .sort(),
    [...sourceFiles].sort(),
  );
  assert.deepEqual(readdirSync(join(dir, "packages/website")).includes("public"), false);
});
