#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";

function desktopDirectory() {
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Amarre");
  if (process.platform === "win32")
    return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Amarre");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "amarre");
}

// Show the supported version before loading node:sqlite on older Node installations.
const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && (minor < 23 || (minor === 23 && patch < 4)))) {
  console.error(
    "Amarre requires Node.js 22.23.4 or later. This computer is running " + process.version + ".",
  );
  process.exit(1);
}

// Set writable paths before the server modules resolve their model and database locations.
const directory = desktopDirectory();
process.env.AMARRE_DATA ||= join(directory, "collection");
process.env.AMARRE_ENGINE ||= join(directory, "engine");
const { startServer } = await import("./server.js");
await startServer();
