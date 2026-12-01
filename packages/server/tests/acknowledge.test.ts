import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Collection } from "#server/collection";
import { AppError, type JsonObject } from "#server/core";
import { clearedSourceWarning, fingerprint, merge } from "#server/sync";

test("the cleared-source warning stays until an explicit, current acknowledgement", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-acknowledge-"));
  const c = new Collection(
    dir,
    async () => ({}),
    () => false,
  );
  t.after(() => {
    c.stop();
    c.db.close();
    rmSync(dir, { recursive: true });
  });
  const card = {
    title: "Quoted title",
    summary: "A summary that may still quote the pasted source.",
    topics: ["Systems"],
    takeaways: ["One"],
    question: "What changed?",
    method: "OpenAI · test",
    evidence: [{ kind: "Post text", text: "Caption" }],
    warnings: ["Another warning", clearedSourceWarning],
    _edited: ["summary"],
  };
  c.db
    .prepare(
      "INSERT INTO entries(id,identity,url,source,created,state,result,supplied) VALUES(?,?,?,?,?,'Ready',?,'')",
    )
    .run("a".repeat(32), "X/1", "https://x.com/a/status/1", "X", 1, JSON.stringify(card));
  const id = "a".repeat(32);
  const entry = () => (c.snapshot(null, false).entries as JsonObject[])[0];
  const stored = () =>
    JSON.parse(String(c.db.prepare("SELECT result FROM entries WHERE id=?").get(id)!.result));
  const fieldsOf = (e: JsonObject) => ({
    title: e.title,
    summary: e.summary,
    topics: e.topics,
    takeaways: e.takeaways,
    question: e.question,
  });
  const conflict = (action: () => unknown) =>
    assert.throws(action, (e) => e instanceof AppError && e.status === 409);

  const first = entry();
  assert.equal(first.sourceCleared, true);
  assert.equal(first.sourceRevision, fingerprint(""));

  // An unrelated edit, as the web editor or Obsidian sends it, keeps the warning.
  c.update({ id, revision: first.revision, fields: { ...fieldsOf(first), title: "Revised" } });
  const edited = entry();
  assert.equal(edited.title, "Revised");
  assert.equal(edited.sourceCleared, true);
  assert.ok(edited.warnings.includes(clearedSourceWarning));

  // A retry that keeps edited fields keeps the warning too.
  assert.ok(
    merge(stored(), { title: "New", summary: "New", warnings: [] }).warnings.includes(
      clearedSourceWarning,
    ),
  );

  // The acknowledgement is refused for a card the reviewer did not see.
  conflict(() =>
    c.update({
      id,
      revision: first.revision,
      sourceRevision: edited.sourceRevision,
      acknowledgeClearedSource: true,
      fields: fieldsOf(edited),
    }),
  );
  // It is also refused when the pasted source differs from the one reviewed.
  conflict(() =>
    c.update({
      id,
      revision: edited.revision,
      sourceRevision: fingerprint("Pasted again on another device"),
      acknowledgeClearedSource: true,
      fields: fieldsOf(edited),
    }),
  );
  conflict(() =>
    c.update({
      id,
      revision: edited.revision,
      acknowledgeClearedSource: true,
      fields: fieldsOf(edited),
    }),
  );
  assert.ok(stored().warnings.includes(clearedSourceWarning));

  // A save with no field changes can acknowledge the warning.
  const before = stored();
  const document = c.update({
    id,
    revision: edited.revision,
    sourceRevision: edited.sourceRevision,
    acknowledgeClearedSource: true,
    fields: fieldsOf(edited),
  });
  assert.equal(document.revision, edited.revision);
  const after = stored();
  assert.deepEqual(after.warnings, ["Another warning"]);
  assert.deepEqual({ ...after, warnings: before.warnings }, before);
  assert.equal(entry().sourceCleared, false);

  // Once acknowledged, later retries and repeated acknowledgements leave it dismissed.
  assert.ok(
    !merge(after, { title: "New", summary: "New", warnings: [] }).warnings?.includes(
      clearedSourceWarning,
    ),
  );
  c.update({
    id,
    revision: edited.revision,
    acknowledgeClearedSource: true,
    fields: fieldsOf(edited),
  });
  assert.deepEqual(stored().warnings, ["Another warning"]);
});

test("an acknowledgement can accompany an edit of the reviewed card", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "amarre-acknowledge-"));
  const c = new Collection(
    dir,
    async () => ({}),
    () => false,
  );
  t.after(() => {
    c.stop();
    c.db.close();
    rmSync(dir, { recursive: true });
  });
  const id = "b".repeat(32);
  c.db
    .prepare(
      "INSERT INTO entries(id,identity,url,source,created,state,result,supplied) VALUES(?,?,?,?,?,'Ready',?,'')",
    )
    .run(
      id,
      "X/2",
      "https://x.com/a/status/2",
      "X",
      2,
      JSON.stringify({
        title: "Title",
        summary: "Quotes the pasted text",
        topics: [],
        takeaways: [],
        question: "",
        warnings: [clearedSourceWarning],
        _edited: [],
      }),
    );
  const e = (c.snapshot(null, false).entries as JsonObject[])[0];
  c.update({
    id,
    revision: e.revision,
    sourceRevision: e.sourceRevision,
    acknowledgeClearedSource: true,
    fields: { title: "Title", summary: "Rewritten", topics: [], takeaways: [], question: "" },
  });
  const saved = (c.snapshot(null, false).entries as JsonObject[])[0];
  assert.equal(saved.summary, "Rewritten");
  assert.equal(saved.sourceCleared, false);
  assert.deepEqual(saved.warnings, []);
});
