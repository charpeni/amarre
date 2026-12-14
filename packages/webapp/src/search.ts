import type { Evidence } from "@amarre/contracts";
import { broadTags, hasAITopic } from "./broad-tags.js";
import { esc } from "./graph.js";

export interface Searchable {
  id: string;
  title?: string;
  author?: string;
  source: string;
  url: string;
  topics?: string[];
  state?: string;
  summary?: string;
  body?: string;
  takeaways?: string[];
  practice?: string;
  question?: string;
  created: number;
}

export type SearchHit = { id: string; evidence: Evidence[] };

const dayLabel = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const timeLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function savedTime(created: number) {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const date = new Date(created);
  const day =
    date.toDateString() === today.toDateString()
      ? "Today"
      : date.toDateString() === yesterday.toDateString()
        ? "Yesterday"
        : dayLabel.format(date);
  return { day, time: timeLabel.format(date) };
}

function fold(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'");
}

function passages(entry: Searchable, evidence: Evidence[]): Evidence[] {
  const topics = entry.topics ?? [];
  const { day, time } = savedTime(entry.created);
  return [
    { kind: "Title", text: entry.title ?? "" },
    { kind: "Author", text: entry.author ? "@" + entry.author.replace(/^@/, "") : "" },
    {
      kind: "Topic",
      text: [...topics, ...broadTags(topics), hasAITopic(topics) ? "AI" : ""].join(" "),
    },
    { kind: "Summary", text: entry.summary ?? "" },
    ...(entry.body && entry.body !== entry.summary ? [{ kind: "Note", text: entry.body }] : []),
    { kind: "Takeaway", text: entry.takeaways?.join(" ") || entry.practice || "" },
    { kind: "Recall", text: entry.question ?? "" },
    ...evidence,
    { kind: "Link", text: entry.url },
    { kind: "Saved", text: [entry.source, entry.state, day, time].join(" ") },
  ];
}

// Keep original punctuation and graphemes in the highlighted passage.
function snippet(kind: string, text: string, terms: string[]) {
  const normalized = fold(text);
  const start = Math.min(...terms.map((word) => normalized.indexOf(word)).filter((i) => i >= 0));
  const from = Math.max(0, start - 48);
  const part = text.slice(from, start + Math.max(110, terms[0].length));
  const folded = fold(part);
  let html = "",
    index = 0,
    end = 0;
  for (const char of part) {
    const size = fold(char).length;
    if (size && index >= end) {
      if (end) html += "</mark>";
      end = 0;
      const word = terms.find((term) => folded.startsWith(term, index));
      if (word) {
        end = index + word.length;
        html += "<mark>";
      }
    }
    html += esc(char);
    index += size;
  }
  if (end) html += "</mark>";
  return (
    '<span class="search-passage"><strong>' +
    esc(kind) +
    "</strong> " +
    (from ? "…" : "") +
    html +
    (from + part.length < text.length ? "…" : "") +
    "</span>"
  );
}

export function searchSaves<T extends Searchable>(
  entries: T[],
  query: string,
  hits: SearchHit[] = [],
) {
  const phrase = fold(query.trim().replace(/\s+/g, " "));
  if (!phrase) return entries.map((entry) => ({ entry, match: "", score: 0 }));
  const terms = [...new Set(phrase.split(" "))].sort((a, b) => b.length - a.length);
  const evidence = new Map(hits.map((hit) => [hit.id, hit.evidence]));
  const results = [];
  for (const entry of entries) {
    const found = new Set<string>();
    let best: Evidence | undefined;
    let score = 0;
    for (const passage of passages(entry, evidence.get(entry.id) ?? [])) {
      const text = passage.text.replace(/\s+/g, " ");
      const normalized = fold(text);
      const words = terms.filter((word) => normalized.includes(word));
      if (!words.length) continue;
      for (const word of words) found.add(word);
      const weight =
        (normalized.includes(phrase) ? 100 : 0) +
        words.length * 2 +
        Number(passage.kind === "Title");
      if (weight > score) {
        score = weight;
        best = { kind: passage.kind, text };
      }
    }
    if (found.size === terms.length && best)
      results.push({ entry, score, match: snippet(best.kind, best.text, terms) });
  }
  return results.sort((a, b) => b.score - a.score);
}
