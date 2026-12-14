import type { Evidence, FieldValues, SyncDocument } from "@amarre/contracts";
import { AppError, hash, object, type JsonObject } from "./core.js";

export const fields = ["title", "summary", "topics", "takeaways", "question"] as const;

export type Field = (typeof fields)[number];

export interface Row {
  id: string;
  identity: string;
  url: string;
  source: string;
  created: number;
  state: string;
  result: string;
  supplied: string;
  error: string;
  replace_revision: string | null;
  import_batch?: string | null;
}

export function excerptCard(text: string) {
  // Match the original Python reader's character limits, including pasted Unicode text.
  const summary = Array.from(text.slice(0, 900)).slice(0, 450).join("");
  // oxlint-disable-next-line no-control-regex -- Python splitlines also treats ASCII file, group and record separators as line breaks.
  const firstLine = summary.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u, 1)[0];
  return {
    title: Array.from(firstLine).slice(0, 100).join(""),
    summary,
    takeaways: [],
    topics: ["Unclassified"],
    question: "What idea do you want to remember?",
    method: "Source excerpt",
  };
}

export function edited(result: JsonObject): string[] {
  if (result._edited) return result._edited;
  // Older notes have no edit history. Only the deterministic excerpt has a known baseline.
  const text = result.evidence?.[0]?.text;
  const baseline =
    result.method === "Source excerpt" && typeof text === "string" ? excerptCard(text) : undefined;
  return fields.filter(
    (k) => k in result && (!baseline || JSON.stringify(result[k]) !== JSON.stringify(baseline[k])),
  );
}

export function fingerprint(value: unknown) {
  return hash(JSON.stringify(value)).subarray(0, 16).toString("base64url");
}

export function document(row: Row, result: JsonObject = JSON.parse(row.result)): SyncDocument {
  const values: FieldValues = {
    title: result.title ?? "",
    summary: result.summary ?? "",
    topics: result.topics ?? [],
    takeaways: result.takeaways ?? [],
    question: result.question ?? "",
  };
  return {
    id: row.id,
    url: row.url,
    fields: values,
    revision: fields.map((k) => fingerprint(values[k])).join("."),
  };
}

export function validate(k: Field, v: unknown) {
  if (k === "topics" || k === "takeaways") {
    const [count, length] = k === "topics" ? [10, 60] : [32, 2000];
    if (
      !Array.isArray(v) ||
      v.length > count ||
      !v.every((x) => typeof x === "string" && x.trim() && [...x].length <= length)
    )
      throw new AppError("Invalid " + k + ".");
  } else if (
    typeof v !== "string" ||
    [...v].length > { title: 300, summary: 30000, question: 2000 }[k] ||
    (k === "title" && !v.trim())
  )
    throw new AppError("Invalid " + k + ".");
}

export function reconcile(row: Row | undefined, input: JsonObject) {
  const requested = input.fields;
  if (
    !object(requested) ||
    Object.keys(requested).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(requested, k))
  )
    throw new AppError("Send a linked entry and its five editable fields.");
  if (typeof input.revision !== "string" || !/^[-\w]{22}(?:\.[-\w]{22}){4}$/.test(input.revision))
    throw new AppError("The note is missing its Amarre revision.");
  if (row?.state !== "Ready")
    throw new AppError("This entry is unavailable or still processing.", 409);
  const result = JSON.parse(row.result);
  const current = document(row, result);
  const base = input.revision.split(".");
  const updates: JsonObject = {};
  const conflicts: string[] = [];
  fields.forEach((k, i) => {
    const value = requested[k];
    if (JSON.stringify(value) === JSON.stringify(current.fields[k])) return;
    validate(k, value);
    if (fingerprint(value) === base[i]) return;
    if (fingerprint(current.fields[k]) !== base[i]) conflicts.push(k);
    else updates[k] = value;
  });
  if (conflicts.length)
    throw new AppError(
      "Both copies changed " + conflicts.join(", ") + ". Review both versions.",
      409,
    );
  // Only an explicit review dismisses the cleared-source warning. Ordinary edits keep it.
  const acknowledged =
    input.acknowledgeClearedSource === true &&
    Array.isArray(result.warnings) &&
    result.warnings.includes(clearedSourceWarning);
  if (acknowledged) {
    // The reviewer must have seen this exact card and the current pasted source.
    if (input.revision !== current.revision || input.sourceRevision !== fingerprint(row.supplied))
      throw new AppError(
        "This note or its source text changed. Reopen the entry to review the warning.",
        409,
      );
    result.warnings = result.warnings.filter((w: unknown) => w !== clearedSourceWarning);
  }
  if (Object.keys(updates).length) {
    result._edited = [...new Set([...edited(result), ...Object.keys(updates)])].sort();
    Object.assign(result, updates);
  }
  return {
    result,
    changed: acknowledged || Object.keys(updates).length > 0,
    document: document(row, result),
  };
}

export function setSourceText(result: JsonObject, text: string) {
  const evidence = (result.evidence ?? []).filter(
    (item: JsonObject) => item.kind !== "Your source text",
  );
  if (text.trim()) evidence.push({ kind: "Your source text", text: text.trim() });
  result.evidence = evidence;
}

export const clearedSourceWarning =
  "The pasted source was cleared. Saved note fields may still quote it. Choose Edit entry to revise them, or regenerate all five fields.";

const normalized = (text: string) => text.trim().replace(/\s+/gu, " ");

export function mergeEvidence(previous: Evidence[], fresh: Evidence[], duplicate = false) {
  const retained = previous.filter(
    (old) =>
      !fresh.some((item) => {
        if (old.kind !== item.kind) return false;
        if (old.kind === "Post text" && item.partial && !old.partial) return false;
        if (old.kind === "Transcript" || old.kind === "On-screen text") {
          // A partial read can yield one clip even when the saved text belongs to another.
          if (!old.attachmentId) return normalized(old.text) === normalized(item.text);
          if (old.attachmentId !== item.attachmentId || item.partial) return false;
        }
        return !duplicate || old.text === item.text;
      }),
  );
  for (const item of fresh) {
    if (
      item.kind === "Post text" &&
      item.partial &&
      retained.some((old) => old.kind === item.kind && !old.partial)
    )
      continue;
    if (item.partial && item.attachmentId) {
      const index = retained.findIndex(
        (old) => old.kind === item.kind && old.attachmentId === item.attachmentId,
      );
      if (index !== -1) {
        const old = retained[index];
        // Older OCR records may have exhausted the shared frame budget without
        // recording it. Only an explicit false establishes a complete reading.
        if (old.partial !== false) {
          const lines = new Map<string, string>();
          for (const line of [...old.text.split("\n"), ...item.text.split("\n")]) {
            const key = normalized(line).toLowerCase();
            if (key && !lines.has(key)) lines.set(key, line);
          }
          retained[index] = { ...old, text: [...lines.values()].join("\n"), partial: true };
        }
        continue;
      }
    }
    if (
      !retained.some(
        (old) =>
          old.kind === item.kind &&
          old.attachmentId === item.attachmentId &&
          old.text === item.text,
      )
    )
      retained.push(item);
  }
  return retained;
}

export function merge(
  previous: JsonObject,
  incoming: JsonObject,
  options: { duplicate?: boolean; replaceCard?: boolean } = {},
): JsonObject {
  const fallback = incoming.method === "Source excerpt";
  const saved = options.replaceCard && !fallback ? [] : edited(previous);
  const result = { ...incoming, _edited: saved.toSorted() } as JsonObject;
  if (Object.keys(previous).length) {
    if (!incoming.author && previous.author) result.author = previous.author;
    const keepCard = options.duplicate && previous.method !== "Source excerpt";
    const protectedFields = keepCard || fallback ? fields : saved;
    for (const k of protectedFields) if (k in previous) result[k] = previous[k];
    if (protectedFields.includes("summary") && "summary" in previous) {
      if (previous.method) result.method = previous.method;
      else delete result.method;
    }
    result.evidence = mergeEvidence(
      previous.evidence ?? [],
      incoming.evidence ?? [],
      !!options.duplicate,
    );
    if (keepCard)
      result.warnings = [...new Set([...(previous.warnings ?? []), ...(incoming.warnings ?? [])])];
    else if (protectedFields.length && previous.warnings?.includes(clearedSourceWarning))
      result.warnings = [...new Set([...(result.warnings ?? []), clearedSourceWarning])];
  }
  return result;
}
