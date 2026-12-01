import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { unzipSync } from "fflate";
import { validate } from "#server/sync";

test("Markdown ZIP exports can be extracted with long Unicode titles and colliding links", async (t) => {
  const { vaultFiles, zipFiles } = await import(
    new URL("../../webapp/dist/vault.js", import.meta.url).href
  );
  const dir = mkdtempSync(join(tmpdir(), "amarre-export-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const notes = ["漢".repeat(100), "漢".repeat(101), "a".repeat(99) + "🌱"].map((title, i) => {
    validate("title", title);
    return {
      id: String(i),
      title,
      topics: ["Design"],
      source: "X",
      created: i,
      summary: "",
      question: "",
    };
  });
  const archive = unzipSync(new Uint8Array(await zipFiles(vaultFiles(notes)).arrayBuffer()));
  const paths = Object.keys(archive);
  assert.equal(paths.length, notes.length + 1);
  const index = new TextDecoder().decode(archive["Amarre/Topics/Design.md"]);
  for (const path of paths) {
    const name = path.split("/").at(-1)!;
    assert.ok(Buffer.byteLength(name) <= 255);
    assert.ok(!name.includes("�"));
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), archive[path], { flag: "wx" });
    if (path.startsWith("Amarre/Notes/"))
      assert.ok(index.includes("[[" + path.slice(0, -3) + "]]"));
  }
  assert.ok(paths.some((path) => path.endsWith(" (2).md")));
});

test("Markdown export keeps a recall question when the summary is empty", async () => {
  const { vaultFiles } = await import(new URL("../../webapp/dist/vault.js", import.meta.url).href);
  const base = { topics: [], source: "X", created: 0, summary: "", practice: "" };
  const files: Map<string, string> = vaultFiles([
    // A field-guide entry whose summary was emptied in the editor or in Obsidian.
    { ...base, id: "1", title: "Field", field: true, body: "", question: "Why does it hold?" },
    // A browser-local note saved from a link without post text.
    { ...base, id: "2", title: "Local", body: "", question: "What did this teach you?" },
    { ...base, id: "3", title: "Both", body: "The idea.", question: "How would you use it?" },
    { ...base, id: "4", title: "Neither", body: "", question: "  " },
    { ...base, id: "5", title: "Summary only", body: "Only the idea.", question: "" },
  ]);
  const note = (title: string) => files.get("Amarre/Notes/" + title + ".md")!;
  assert.ok(note("Field").endsWith("\n\n## Recall\n\nWhy does it hold?\n"));
  assert.ok(!note("Field").includes("## Key idea"));
  assert.ok(note("Local").endsWith("\n\n## Recall\n\nWhat did this teach you?\n"));
  assert.ok(
    note("Both").endsWith("## Key idea\n\nThe idea.\n\n## Recall\n\nHow would you use it?\n"),
  );
  assert.ok(!note("Neither").includes("## Recall"));
  assert.ok(note("Summary only").endsWith("## Key idea\n\nOnly the idea.\n"));
});
