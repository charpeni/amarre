import type { FieldValues as Fields, SyncDocument as Entry } from "@amarre/contracts";

export const entriesDirectory = "Amarre/Entries";

export const topicsDirectory = "Amarre/Topics";

export type { SyncDocument as Entry } from "@amarre/contracts";

type Properties = Record<string, unknown> & { amarre_id: string };

export interface LinkedNote {
  properties: Properties;
  fields: Record<keyof Fields, unknown>;
}

export function readNote(
  text: string,
  parseYaml: (text: string) => Record<string, unknown> | null,
): LinkedNote | null {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!header) return null;
  const properties: Record<string, unknown> | null = parseYaml(header[1]);
  if (!properties || typeof properties.amarre_id !== "string") return null;
  // One newline separates the properties from the body. Preserve the author's Markdown.
  const summary = text
    .slice(header[0].length)
    .replace(/\r\n/g, "\n")
    .replace(/^\n/, "")
    .replace(/\n$/, "");

  function list(value: unknown, name: string): string[] {
    if (value == null) return [];
    if (typeof value === "string") return value ? [value] : [];
    if (!Array.isArray(value) || !value.every((item): item is string => typeof item === "string")) {
      throw Error(name + " must contain text.");
    }
    return value;
  }

  return {
    properties: { ...properties, amarre_id: properties.amarre_id },
    fields: {
      title: properties.title,
      summary,
      topics: list(properties.topics, "topics"),
      takeaways: list(properties.takeaways, "takeaways"),
      question: properties.recall ?? "",
    },
  };
}

function escapeCharacter(char: string): string {
  return "~" + char.codePointAt(0)!.toString(16).padStart(2, "0");
}

export function safeName(name: string): string {
  // Encode forbidden filename characters and trailing dots/spaces using the same
  // scheme as existing vaults. Escape literal tildes to keep the mapping unique.
  const encoded = Array.from(name, (char) =>
    char.charCodeAt(0) < 32 || '<>:"/\\|?*#^[]~'.includes(char) ? escapeCharacter(char) : char,
  ).join("");
  return encoded.replace(/[. ]+$/, (tail) => Array.from(tail, escapeCharacter).join(""));
}

export function topicPath(topic: string): string {
  return topicsDirectory + "/Topic - " + safeName(topic);
}

export function renderNote(
  entry: Entry,
  stringifyYaml: (value: object) => string,
  previous?: LinkedNote,
): string {
  const { fields } = entry;
  const properties = {
    ...previous?.properties,
    amarre_id: entry.id,
    amarre_revision: entry.revision,
    source: entry.url,
    title: fields.title,
    topics: fields.topics,
    takeaways: fields.takeaways,
    recall: fields.question,
    connections: fields.topics.map((topic) => "[[" + topicPath(topic) + "]]"),
  };
  return "---\n" + stringifyYaml(properties).trimEnd() + "\n---\n\n" + fields.summary + "\n";
}

// Reading Markdown normalizes CRLF. Use the exact stored bytes in a title-only
// edit as well as in the comparison so sync doesn't pin an untouched summary.
export function fieldsForSync(local: LinkedNote["fields"], remote: Fields) {
  return local.summary === remote.summary.replace(/\r\n/g, "\n")
    ? { ...local, summary: remote.summary }
    : local;
}

export function sameFields(local: LinkedNote["fields"], remote: Fields): boolean {
  const keys = ["title", "summary", "topics", "takeaways", "question"] as const;
  return keys.every((key) => JSON.stringify(local[key]) === JSON.stringify(remote[key]));
}
