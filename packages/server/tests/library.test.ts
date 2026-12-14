import assert from "node:assert/strict";
import test from "node:test";

test("broad tags group existing categories and concepts once per save", async () => {
  const { broadTags } = await import(
    new URL("../../webapp/dist/broad-tags.js", import.meta.url).href
  );
  assert.deepEqual(broadTags(["Frontend", "Parallax", "Kinetic typography", "css"]), [
    "Frontend",
    "Design",
  ]);
  assert.deepEqual(broadTags(["AI & Machine Learning", "Software Design"]), ["Engineering"]);
  assert.deepEqual(broadTags(["Other", "product design", " AI "]), ["Design"]);
  assert.deepEqual(broadTags(["Data Engineering", "Security", "Hardware"]), [
    "Data",
    "Security",
    "Hardware",
  ]);
  assert.deepEqual(broadTags(["Sailing", "Unclassified"]), ["Other"]);
  assert.deepEqual(broadTags([]), ["Other"]);
});

test("AI stays discoverable while broad tags follow the subject", async () => {
  const { broadTags, broadTagName, mapTopics } = await import(
    new URL("../../webapp/dist/broad-tags.js", import.meta.url).href
  );
  const review = ["AI & Machine Learning", "Code review", "Claude Code", "Prompting", "AI"];
  assert.deepEqual(broadTags(review), ["Engineering"]);
  assert.deepEqual(mapTopics(review), ["Code review", "Claude Code", "Prompting", "AI"]);
  assert.deepEqual(mapTopics(["AI & Machine Learning"]), ["AI"]);
  assert.deepEqual(broadTags(["AI & Machine Learning", "LLM", "Prompt engineering"]), ["Other"]);
  assert.deepEqual(broadTags(["Frontend", "Parallax", "Whisper"]), ["Frontend", "Design"]);
  assert.deepEqual(mapTopics(["Frontend", "Parallax"]), ["Frontend", "Parallax"]);
  const comparison = ["Whisper", "Qwen", "Transcription accuracy"];
  assert.deepEqual(broadTags(comparison), ["Models & ML"]);
  assert.deepEqual(mapTopics(comparison), [...comparison, "AI"]);
  assert.deepEqual(broadTags(["Models & ML"]), ["Models & ML"]);
  assert.equal(broadTagName("AI"), undefined);
  assert.equal(broadTagName("models & ml"), "Models & ML");
});

test("fresh libraries are empty and only untouched legacy starters are hidden", async () => {
  const { parseLibrary } = await import(
    new URL("../../webapp/dist/knowledge.js", import.meta.url).href
  );
  const starter = {
    id: "starter-1",
    sample: true,
    title: "Why we forget what we learn",
    source: "Instagram",
    topics: ["Memory", "Learning"],
    summary: "How spaced repetition helps ideas stick beyond the first read.",
    body: "Retrieving an idea after a delay gives you practice finding it again. Space short recall sessions across several days, and shorten the interval when an idea is hard to recall.",
    question: "Why is recalling an idea after a delay useful?",
    practice: "Close a note you read yesterday. Write one thing you remember before looking back.",
    url: "",
    due: 0,
    repetitions: 0,
    created: 12345,
    cover: 0,
  };
  const personal = { ...starter, sample: false, id: "my-note", url: "https://x.com/a/status/123" };
  assert.deepEqual(parseLibrary(null), []);
  assert.deepEqual(parseLibrary("[]"), []);
  assert.deepEqual(parseLibrary(JSON.stringify([starter, personal])), [personal]);
  for (const change of [
    { title: "My title" },
    { topics: ["My topic"] },
    { question: "My question?" },
    { due: 98765, repetitions: 0 },
    { repetitions: 1 },
  ]) {
    const edited = { ...starter, ...change };
    assert.deepEqual(parseLibrary(JSON.stringify([edited])), [edited]);
  }
});

test("Slack DMs yield one canonical link per post without copying the conversation", async () => {
  const { importMessages } = await import(
    new URL("../../webapp/dist/knowledge.js", import.meta.url).href
  );
  const messages = `[10:42 AM] Mira: Don't use this as a title or #topic.
<https://mobile.twitter.com/alice/status/123/photo/1?s=20|look at this> and (instagram.com/reels/abc/?igsh=1).
My follow-up: https://x.com/i/web/status/123,https://x.com/bob/status/456.
https://example.org, x.com/settings, https://notx.com/bob/status/999
https://www.instagram.com/reel/abc/ — a repeat`;
  assert.deepEqual(importMessages(messages), [
    { source: "X", url: "https://x.com/alice/status/123" },
    { source: "Instagram", url: "https://www.instagram.com/reel/abc/" },
    { source: "X", url: "https://x.com/bob/status/456" },
  ]);
});

test("Slack JSON accepts message links, unfurls and rich-text blocks", async () => {
  const { importMessages } = await import(
    new URL("../../webapp/dist/knowledge.js", import.meta.url).href
  );
  const messages = [
    {
      text: "Mira: <https://x.com/alice/status/123|https://x.com/wrong/status/999>",
      attachments: [
        {
          title: "Unrelated preview title",
          original_url: "https://twitter.com/alice/status/123",
          title_link: "https://instagram.com/p/first",
          text: "Unrelated preview text",
        },
      ],
      blocks: [
        {
          type: "rich_text",
          elements: [
            { elements: [{ type: "link", url: "https://instagram.com/share/reel/second" }] },
          ],
        },
      ],
      metadata: { url: "https://x.com/ignored/status/789" },
    },
  ];
  const expected = [
    { source: "X", url: "https://x.com/alice/status/123" },
    { source: "Instagram", url: "https://www.instagram.com/p/first/" },
    { source: "Instagram", url: "https://www.instagram.com/share/reel/second/" },
  ];
  assert.deepEqual(importMessages(JSON.stringify({ messages }), true), expected);
  assert.deepEqual(importMessages(JSON.stringify(messages)), expected);
  assert.throws(() => importMessages("[invalid", true), /JSON file could not be read/);
  assert.throws(() => importMessages('{"channels":[]}', true), /list of messages/);
});

test("browser note edits merge by field, preserve reviews and refuse stale overwrites", async () => {
  const { makeNote, postURL, mergeBrowserNote } = await import(
    new URL("../../webapp/dist/knowledge.js", import.meta.url).href
  );
  const base = makeNote(postURL("https://x.com/test/status/123"), "First", "Body");
  const latest = { ...base, body: "Newer body", summary: "Newer body", repetitions: 3 };
  const draft = { ...base, title: "Edited title" };
  assert.deepEqual(mergeBrowserNote(base, latest, draft), { ...latest, title: draft.title });
  assert.throws(
    () => mergeBrowserNote(base, latest, { ...draft, body: "Another body" }),
    /Both tabs/,
  );
  assert.throws(() => mergeBrowserNote(base, undefined, draft), /removed/);
});

test("cleanup requires accepted, ready, unchanged copies, including on a second review", async () => {
  const { makeNote, postURL, cleanupCandidates, urlKey } = await import(
    new URL("../../webapp/dist/knowledge.js", import.meta.url).href
  );
  const states = ["Ready", "Queued", "Needs attention", "Ready", "Ready", "Ready"];
  const notes = states.map((_, i) =>
    makeNote(postURL("https://x.com/test/status/" + i), "Note " + i, "Personal text"),
  );
  const originals = new Map(notes.map((n) => [n.id, JSON.stringify(n)]));
  const accepted = new Map(notes.map((n, i) => [urlKey(n.url), String(i)]));
  const entries = states.map((state, i) => ({
    id: String(i),
    state,
    error: i === 4 ? "Interrupted" : "",
  }));
  notes[3].body = "Changed";
  entries.pop();
  assert.deepEqual(cleanupCandidates(notes, originals, accepted, entries), [notes[0]]);
  notes[0].repetitions++;
  assert.deepEqual(cleanupCandidates(notes, originals, accepted, entries), []);
});

test("search ranks phrases, matches across sources and safely highlights evidence", async () => {
  const { searchSaves } = await import(
    new URL("../../webapp/dist/search.js", import.meta.url).href
  );
  const first = {
    id: "1",
    created: 5,
    source: "X",
    url: "https://x.com/test/status/1",
    title: "Prompts that feel ambitious",
    question: "Recall",
    topics: ["Design"],
  };
  const second = { ...first, id: "2", title: "Ambitious prompts" };
  const hits = [{ id: "1", evidence: [{ kind: "Transcript", text: "<example> café’s workshop" }] }];
  const ranked = searchSaves([first, second], "ambitious prompts", hits);
  assert.deepEqual(
    ranked.map((hit: { entry: { id: string } }) => hit.entry.id),
    ["2", "1"],
  );
  const results = searchSaves([first, second], "cafe's recall", hits);
  assert.equal(results.length, 1);
  assert.match(results[0].match, /Recall/);
  const excerpt = searchSaves([first], "cafe's", hits)[0].match;
  assert.match(excerpt, /Transcript/);
  assert.match(excerpt, /&lt;example&gt; <mark>café’s<\/mark>/);
  assert.equal(searchSaves([first], "status/1").length, 1);
  assert.equal(searchSaves([first], "workshop missing", hits).length, 0);
});
