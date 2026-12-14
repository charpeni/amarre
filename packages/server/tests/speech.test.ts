import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test(
  "switching speech off during the first download stops uploads for every clip",
  { skip: process.platform === "win32" },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "amarre-speech-switch-"));
    const previous = process.env.AMARRE_ENGINE;
    process.env.AMARRE_ENGINE = dir;
    t.after(() => {
      if (previous === undefined) delete process.env.AMARRE_ENGINE;
      else process.env.AMARRE_ENGINE = previous;
      rmSync(dir, { recursive: true, force: true });
    });
    // The server resolves engine paths at module initialization.
    const { Settings } = await import("#server/providers");
    const { makeEntry } = await import("#server/analysis");
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(
      join(bin, "ffprobe"),
      `#!/bin/sh
echo '{"format":{"duration":30},"streams":[{"codec_type":"audio"}]}'
`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(bin, "ffmpeg"),
      `#!/bin/sh
for last do :; done
case "$last" in
 *.wav) head -c 8000 /dev/zero > "$last";;
esac
`,
      { mode: 0o700 },
    );
    const settings = new Settings(dir);
    await settings.save({ provider: "local", speech: "elevenlabs", speechKey: "fixture" });
    let media = 0;
    const uploads: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL) => {
      if (String(url).startsWith("https://video.twimg.com/")) {
        if (++media === 1) await settings.save({ provider: "local", speech: "off" });
        return new Response("video fixture");
      }
      uploads.push(String(url));
      return Response.json({ text: "Unexpected upload" });
    });
    const entry = await makeEntry(
      "https://x.com/example/status/123",
      "",
      async () => {},
      settings,
      async (url) => ({
        url: String(url),
        author: "example",
        body: "Post text",
        hasDescriptions: false,
        assets: [1, 2].map((i) => ({
          kind: "video" as const,
          url: "https://video.twimg.com/sample" + i,
        })),
      }),
    );
    assert.equal(media, 2);
    assert.deepEqual(uploads, []);
    assert.match(entry.warnings.join(" "), /Transcription settings changed/);
    assert.ok(!entry.evidence.some((item) => item.kind === "Transcript"));
  },
);
