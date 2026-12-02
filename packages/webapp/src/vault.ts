import { topicGraph, type Note } from "./knowledge.js";

const safeName = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|#[\]^]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.]+|[. ]+$/g, "") || "Untitled";
const utf8 = new TextEncoder();

function exportName(base: string, suffix: string) {
  let name = "",
    bytes = utf8.encode(suffix + ".md").length;
  for (const char of base) {
    bytes += utf8.encode(char).length;
    if (bytes > 255 || name.length + char.length > 100) break;
    name += char;
  }
  return name.replace(/[. ]+$/, "") + suffix;
}

function uniqueNames(items: [string, string][]) {
  const used = new Set<string>(),
    names = new Map<string, string>();
  for (const [key, title] of items) {
    let base = safeName(title);
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base)) base = "Note " + base;
    let name = exportName(base, ""),
      n = 2;
    while (used.has(name.toLowerCase())) name = exportName(base, " (" + n++ + ")");
    names.set(key, name);
    used.add(name.toLowerCase());
  }
  return names;
}

export function vaultFiles(notes: Note[]) {
  const { topics } = topicGraph(notes);
  const topicNames = uniqueNames(topics.map((t) => [t.key, t.name]));
  const noteNames = uniqueNames(notes.map((n) => [n.id, n.title]));
  const files = new Map<string, string>();
  for (const n of notes) {
    const topicLinks = n.topics.map(
      (t) => "[[Amarre/Topics/" + topicNames.get(t.toLowerCase()) + "]]",
    );
    const parts = [
      "---",
      "title: " + JSON.stringify(n.title),
      "source: " + JSON.stringify(n.source),
      "saved: " + new Date(n.created).toISOString(),
      "sample: " + Boolean(n.sample),
      "---",
      "",
      "# " + n.title,
    ];
    if (n.author) parts.push("", "Author: @" + n.author);
    if (n.url) parts.push("", "[Original post](" + n.url + ")");
    if (topicLinks.length) parts.push("", topicLinks.join(" · "));
    if (n.body) parts.push("", "## Key idea", "", n.body);
    // A note with an emptied summary still keeps its recall question.
    if ((n.question || "").trim()) parts.push("", "## Recall", "", n.question);
    if (n.field && n.evidence)
      for (const ev of n.evidence) parts.push("", "## " + ev.kind, "", ev.text);
    if (n.practice) parts.push("", "## Put it into practice", "", n.practice);
    files.set("Amarre/Notes/" + noteNames.get(n.id) + ".md", parts.join("\n") + "\n");
  }
  for (const t of topics) {
    const links = notes
      .filter((n) => n.topics.some((tag) => tag.toLowerCase() === t.key))
      .map((n) => "- [[Amarre/Notes/" + noteNames.get(n.id) + "]]");
    files.set(
      "Amarre/Topics/" + topicNames.get(t.key) + ".md",
      ["# " + t.name, "", "## Related learnings", "", ...links, ""].join("\n"),
    );
  }
  return files;
}

// Stored ZIP entries keep the Markdown readable with standard archive tools.
export function zipFiles(files: ReadonlyMap<string, string>) {
  const encode = new TextEncoder(),
    chunks: BlobPart[] = [],
    directory: BlobPart[] = [];
  const crcTable = Array.from({ length: 256 }, (_, x) => {
    for (let i = 0; i < 8; i++) x = x & 1 ? (x >>> 1) ^ 0xedb88320 : x >>> 1;
    return x >>> 0;
  });

  function header(length: number) {
    const bytes = new Uint8Array(length);
    return { bytes, view: new DataView(bytes.buffer) };
  }

  let offset = 0,
    size = 0;
  for (const [path, content] of files) {
    const name = encode.encode(path),
      data = encode.encode(content);
    let crc = 0xffffffff;
    for (const b of data) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const entry = header(30),
      e = entry.view;
    e.setUint32(0, 0x04034b50, true);
    e.setUint16(4, 20, true);
    e.setUint16(6, 0x800, true);
    e.setUint16(12, 33, true);
    e.setUint32(14, crc, true);
    e.setUint32(18, data.length, true);
    e.setUint32(22, data.length, true);
    e.setUint16(26, name.length, true);
    const central = header(46),
      c = central.view;
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true);
    c.setUint16(14, 33, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    chunks.push(entry.bytes, name, data);
    directory.push(central.bytes, name);
    offset += 30 + name.length + data.length;
    size += 46 + name.length;
  }
  const end = header(22),
    v = end.view;
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, files.size, true);
  v.setUint16(10, files.size, true);
  v.setUint32(12, size, true);
  v.setUint32(16, offset, true);
  return new Blob([...chunks, ...directory, end.bytes], { type: "application/zip" });
}

export function download(blob: Blob, name: string) {
  const a = document.createElement("a"),
    url = URL.createObjectURL(blob);
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
