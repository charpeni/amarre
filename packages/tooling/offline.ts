import { copyFile, mkdir } from "node:fs/promises";

const artifacts = new URL("../../artifacts/", import.meta.url);
await mkdir(artifacts, { recursive: true });
await copyFile(new URL("launcher.html", import.meta.url), new URL("Amarre.html", artifacts));
