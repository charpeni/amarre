import type { Evidence } from "@amarre/contracts";

export interface PostLink {
  source: "Instagram" | "X";
  url: string;
}

export interface Note extends PostLink {
  id: string;
  title: string;
  body: string;
  summary: string;
  topics: string[];
  question: string;
  practice: string;
  author?: string;
  created: number;
  due: number;
  repetitions: number;
  cover: number | null;
  sample: boolean;
  field?: boolean;
  state?: string;
  evidence?: Evidence[];
}

// Older versions saved these six examples into the browser on first use.
const legacyStarters = [
  {
    id: "starter-1",
    title: "Why we forget what we learn",
    source: "Instagram",
    topics: ["Memory", "Learning"],
    summary: "How spaced repetition helps ideas stick beyond the first read.",
    body: "Retrieving an idea after a delay gives you practice finding it again. Space short recall sessions across several days, and shorten the interval when an idea is hard to recall.",
    question: "Why is recalling an idea after a delay useful?",
    practice: "Close a note you read yesterday. Write one thing you remember before looking back.",
  },
  {
    id: "starter-2",
    title: "The shape of good design",
    source: "X",
    topics: ["Design", "Attention", "Creativity"],
    summary: "Using contrast and visual hierarchy to guide attention.",
    body: "Contrast gives the eye a starting point. Decide which action matters most, give it the strongest visual emphasis, then make supporting information easier to scan.",
    question: "How can contrast help someone find the most important action?",
    practice:
      "Pick one screen you use daily. Look away, look back, and name the first thing your eye lands on.",
  },
  {
    id: "starter-3",
    title: "Build systems, not just goals",
    source: "Instagram",
    topics: ["Systems", "Habits", "Learning"],
    summary: "The small routines behind progress that lasts.",
    body: "A goal describes an outcome. A system gives you a repeatable action and a cue to begin. A useful system makes the next step small enough to repeat on a busy day.",
    question: "What would a repeatable system for one of your goals look like?",
    practice:
      "Choose a goal. Write down a cue, a two-minute action, and the next time you will try it.",
  },
  {
    id: "starter-4",
    title: "Give your ideas room to meet",
    source: "X",
    topics: ["Creativity", "Learning", "Design"],
    summary: "Link a new idea to something you already understand.",
    body: "Connecting ideas helps you notice both similarities and differences. Write down what two ideas share, then ask where the comparison stops working.",
    question: "What makes a connection between two notes meaningful?",
    practice: "Open two notes and write a sentence explaining the relationship between them.",
  },
  {
    id: "starter-5",
    title: "A cue for deeper focus",
    source: "Instagram",
    topics: ["Attention", "Habits"],
    summary: "Make it easier to return to a demanding task.",
    body: "A consistent starting cue reduces the number of decisions you need to make before working. End a session by writing the first concrete action for the next one.",
    question: "What can you do at the end of a session to help you start the next one?",
    practice: "Before you close your work, leave one specific instruction for your future self.",
  },
  {
    id: "starter-6",
    title: "Learn by explaining",
    source: "X",
    topics: ["Learning", "Memory"],
    summary: "Find the gaps in an idea by putting it in your own words.",
    body: "Explaining something from memory makes gaps easier to spot. Choose one uncertain step, check it against the source, then explain that step again in simpler language.",
    question: "How can explaining an idea reveal what you need to study next?",
    practice: "Describe an idea in three sentences as if a friend has never heard of it.",
  },
] as const;

function isUntouchedStarter(note: Note) {
  if (
    note.sample !== true ||
    note.due !== 0 ||
    note.repetitions !== 0 ||
    note.url !== "" ||
    note.author
  )
    return false;
  const original = note.cover === null ? undefined : legacyStarters[note.cover];
  return (
    original !== undefined &&
    note.id === original.id &&
    note.title === original.title &&
    note.source === original.source &&
    note.summary === original.summary &&
    note.body === original.body &&
    note.question === original.question &&
    note.practice === original.practice &&
    Array.isArray(note.topics) &&
    note.topics.length === original.topics.length &&
    note.topics.every((topic, index) => topic === original.topics[index])
  );
}

export function parseLibrary(stored: string | null): Note[] {
  if (stored === null) return [];
  const notes = JSON.parse(stored);
  if (!Array.isArray(notes)) throw new Error("Invalid saved library.");
  return notes.filter((note: Note) => !isUntouchedStarter(note));
}

export function postURL(raw: string): PostLink | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/^(www|mobile|m)\./, "");
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.port)
      return null;
    let path;
    if (host === "instagram.com") {
      path = u.pathname.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]+)\/?$/);
      if (!path) {
        const share = u.pathname.match(/^\/share\/(?:(?:p|r|reel)\/)?[\w-]{1,100}\/?$/);
        return share
          ? {
              url: "https://www.instagram.com" + u.pathname.replace(/\/?$/, "/"),
              source: "Instagram",
            }
          : null;
      }
      return {
        url:
          "https://www.instagram.com/" +
          (path[1] === "reels" ? "reel" : path[1]) +
          "/" +
          path[2] +
          "/",
        source: "Instagram",
      };
    }
    if (!["twitter.com", "x.com"].includes(host)) return null;
    path = u.pathname.match(
      /^\/(?:([\w]+)\/status|i\/web\/status)\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/,
    );
    if (!path) return null;
    return { url: "https://x.com/" + (path[1] || "i/web") + "/status/" + path[2], source: "X" };
  } catch {
    return null;
  }
}

export function urlKey(url: string) {
  const p = postURL(url);
  if (!p) return "";
  if (p.source === "X") return "x/" + p.url.split("/").at(-1);
  return p.url.includes("/share/") ? p.url : "instagram/" + p.url.split("/").filter(Boolean).at(-1);
}

export function topicsFrom(text: string) {
  const clean = text
    .split(",")
    .map((x) =>
      x
        .trim()
        .replace(/[[\]#|]/g, "")
        .slice(0, 60),
    )
    .filter(Boolean);
  return [...new Map(clean.map((t) => [t.toLowerCase(), t])).values()].slice(0, 8);
}

function defaultQuestion(body: string, topics: string[]) {
  const definition = body
    .trim()
    .match(/^([^.!?\n]{3,55}?) (?:means|refers to|is defined as|is the process of|is a way to) /i);
  if (definition) return "How would you explain " + definition[1] + " in your own words?";
  if (topics.length) return "What does this post teach you about " + topics[0] + "?";
  return "What idea did you want to remember from this post?";
}

export function suggestedTopics(body: string, known: string[]) {
  const words = body.toLowerCase().match(/[\p{L}\p{N}_-]+/gu) || [];
  const text = " " + words.join(" ") + " ";
  const matches = known.filter((t) => text.includes(" " + t.toLowerCase() + " "));
  const hashtags = [...body.matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}_-]{1,49})/gu)].map((m) => m[1]);
  return topicsFrom([...matches, ...hashtags].join(","));
}

export function makeNote(
  link: PostLink,
  title: string,
  body: string,
  topics: string[] = [],
  question = "",
): Note {
  const first = body.trim().split(/(?<=[.!?])\s+|\n/)[0];
  const displayTitle =
    title.trim() ||
    (first
      ? first.slice(0, 85)
      : link.source + " post " + link.url.split("/").filter(Boolean).at(-1));
  // Local-network HTTP supports getRandomValues even when randomUUID is unavailable.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const id = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return {
    id,
    ...link,
    title: displayTitle,
    body: body.trim(),
    summary: first.slice(0, 175),
    topics,
    question: question.trim() || defaultQuestion(body, topics),
    practice: "",
    created: Date.now(),
    due: 0,
    repetitions: 0,
    cover: null,
    sample: false,
  };
}

export function importMessages(raw: string): Note[] {
  let groups: string[];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    let data: unknown;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw Error(
        "This JSON could not be read. Choose a Slack message JSON file or paste the messages as text.",
      );
    }
    const messages = data && typeof data === "object" && "messages" in data ? data.messages : data;
    if (!Array.isArray(messages))
      throw Error("Choose a Slack JSON file containing a list of messages.");
    groups = messages.map((message: unknown) => {
      if (!message || typeof message !== "object") return "";
      const text: string[] = [];
      if ("text" in message && typeof message.text === "string") text.push(message.text);
      if ("attachments" in message && Array.isArray(message.attachments)) {
        for (const item of message.attachments as unknown[]) {
          if (!item || typeof item !== "object") continue;
          if ("original_url" in item && typeof item.original_url === "string")
            text.push(item.original_url);
          if ("title" in item && typeof item.title === "string") text.push(item.title);
          if ("text" in item && typeof item.text === "string") text.push(item.text);
        }
      }
      return text.join(" ");
    });
  } else {
    groups = trimmed.split(/\n\s*\n/).flatMap((block) => {
      const lines = block.split("\n");
      return lines.filter((l) => /https?:\/\//.test(l)).length > 1 ? lines : [block];
    });
  }
  const notes: Note[] = [],
    seen = new Set<string>();
  for (const group of groups) {
    const urls = group.match(/https?:\/\/[^\s<>|]+/g) || [];
    const body = group
      .replace(/<https?:\/\/[^>]+>/g, "")
      .replace(/https?:\/\/[^\s<>|]+/g, "")
      .replace(/&amp;/g, "&")
      .trim();
    for (const rawURL of urls) {
      const link = postURL(rawURL.replace(/[.,;)]+$/, ""));
      if (!link || seen.has(urlKey(link.url))) continue;
      seen.add(urlKey(link.url));
      notes.push(makeNote(link, "", body));
    }
  }
  return notes;
}

export function topicGraph(notes: ReadonlyArray<Pick<Note, "topics">>) {
  const topics = new Map<string, { key: string; name: string; count: number }>();
  const edges = new Map<string, { pair: [string, string]; count: number }>();
  for (const note of notes) {
    const keys = new Set<string>();
    for (const name of note.topics) {
      const key = name.toLowerCase();
      if (keys.has(key)) continue;
      const topic = topics.get(key) ?? { key, name, count: 0 };
      topic.count++;
      topics.set(key, topic);
      for (const related of keys) {
        const pair: [string, string] = related < key ? [related, key] : [key, related];
        const id = JSON.stringify(pair);
        const edge = edges.get(id) ?? { pair, count: 0 };
        edge.count++;
        edges.set(id, edge);
      }
      keys.add(key);
    }
  }
  return { topics: [...topics.values()], edges: [...edges.values()] };
}
