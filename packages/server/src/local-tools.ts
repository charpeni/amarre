import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export function isLoopbackAddress(address?: string) {
  return address === "::1" || /^(?:::ffff:)?127\.\d+\.\d+\.\d+$/.test(address ?? "");
}

// Probe file metadata only. A match indicates an installation or config, not a subscription.
async function hasFile(path: string, executable = false) {
  try {
    if (!(await stat(path)).isFile()) return false;
    if (executable) await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function detectLocalTools(env = process.env, home = homedir()) {
  const config = env.XDG_CONFIG_HOME || join(home, ".config");
  const opencode = env.OPENCODE_CONFIG_DIR || join(config, "opencode");
  const markers = {
    claude: [
      join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json"),
      join(home, ".claude.json"),
    ],
    codex: [join(env.CODEX_HOME || join(home, ".codex"), "config.toml")],
    opencode: [
      env.OPENCODE_CONFIG,
      join(opencode, "opencode.json"),
      join(opencode, "opencode.jsonc"),
    ],
  };
  const dirs = (env.PATH || "").split(delimiter).filter(isAbsolute);
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  const detected: string[] = [];
  for (const [tool, configs] of Object.entries(markers)) {
    const candidates = dirs.flatMap((dir) => suffixes.map((ext) => join(dir, tool + ext)));
    for (const path of configs) {
      if (path && isAbsolute(path) && (await hasFile(path))) {
        detected.push(tool);
        break;
      }
    }
    if (detected.includes(tool)) continue;
    for (const path of candidates) {
      if (await hasFile(path, true)) {
        detected.push(tool);
        break;
      }
    }
  }
  return detected;
}
