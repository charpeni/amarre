// Docker and the archive builders use the same list even in an extracted source tree without Git.
import { copyFileSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));

const rules = readFileSync(join(root, ".dockerignore"), "utf8")
  .split(/\r?\n/)
  .filter((line) => line && !line.startsWith("#"));
if (rules.shift() !== "**")
  throw new Error("Release inputs must be explicitly listed in .dockerignore.");

export const sourceFiles = rules.map((rule) => {
  // Docker uses [[] to match the opening bracket in Astro route filenames.
  const path = rule.slice(1).replaceAll("[[]", "[");
  if (
    !rule.startsWith("!") ||
    /[*?\\]/.test(rule) ||
    rule.replaceAll("[[]", "").includes("[") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Expected a literal release path in .dockerignore: " + rule);
  }
  return path;
});

export function releaseFile(path: string) {
  const file = resolve(root, path);
  if (realpathSync(file) !== file || !statSync(file).isFile())
    throw new Error("Release input must be a regular file: " + path);
  return file;
}

export function copyReleaseFile(path: string, destination: string) {
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(releaseFile(path), destination);
}
