import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FieldValues } from "@amarre/contracts";
import { Collection } from "#server/collection";
import type { JsonObject } from "#server/core";
import { clearedSourceWarning } from "#server/sync";

// The value sanitization browsers apply to the two kinds of control in the edit form.
class TextInput {
  #value = "";

  get value() {
    return this.#value;
  }

  set value(text: string) {
    this.#value = text.replace(/[\r\n]/g, "");
  }
}

class TextArea {
  #value = "";

  get value() {
    return this.#value;
  }

  set value(text: string) {
    this.#value = text.replace(/\r\n?/g, "\n");
  }
}

test("the edit form returns untouched fields exactly as the server stored them", async (t) => {
  const { controlText, editableFields, submittedFields } = await import(
    new URL("../../webapp/dist/editor.js", import.meta.url).href
  );
  const original: FieldValues = {
    title: "A title\nwrapped in Obsidian",
    summary: "\n# Heading\r\n\r\nA paragraph kept from another editor.\n",
    topics: ["Systems", " spaced topic "],
    takeaways: ["First line\nsecond line of the same takeaway", "Trailing space "],
    question: "\nWhy does the leading break matter?",
  };
  const open = () => {
    const controls: Record<string, TextInput | TextArea> = {};
    for (const key of editableFields) {
      controls[key] = key === "title" ? new TextInput() : new TextArea();
      controls[key].value = controlText(original, key);
    }
    const read = () =>
      Object.fromEntries(editableFields.map((k: string) => [k, controls[k].value]));
    return { controls, read, displayed: read() };
  };

  // The controls do change this text, so sending what they display would be an edit.
  const form = open();
  assert.notEqual(form.displayed.title, original.title);
  assert.notEqual(form.displayed.summary, original.summary);
  assert.notEqual(form.displayed.takeaways.split("\n").length, original.takeaways.length);

  // Saving without touching anything returns every stored value, including the arrays.
  const unchanged = submittedFields(original, form.displayed, form.read());
  assert.deepEqual(unchanged, original);
  assert.equal(unchanged.topics, original.topics);
  assert.equal(unchanged.takeaways, original.takeaways);

  // Editing one field leaves the other four as stored.
  form.controls.question.value = "A new question";
  assert.deepEqual(submittedFields(original, form.displayed, form.read()), {
    ...original,
    question: "A new question",
  });
  const lists = open();
  lists.controls.topics.value = "Systems\n\n  Design  \n";
  assert.deepEqual(submittedFields(original, lists.displayed, lists.read()), {
    ...original,
    topics: ["Systems", "Design"],
  });

  // Against the server: a no-change acknowledgement keeps the card and its revision.
  const dir = mkdtempSync(join(tmpdir(), "amarre-editor-"));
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
  const id = "c".repeat(32);
  c.db
    .prepare(
      "INSERT INTO entries(id,identity,url,source,created,state,result,supplied) VALUES(?,?,?,?,?,'Ready',?,'')",
    )
    .run(
      id,
      "X/3",
      "https://x.com/a/status/3",
      "X",
      3,
      JSON.stringify({ ...original, warnings: [clearedSourceWarning], _edited: ["summary"] }),
    );
  const entry = () => (c.snapshot(null, false).entries as JsonObject[])[0];
  const stored = () =>
    JSON.parse(String(c.db.prepare("SELECT result FROM entries WHERE id=?").get(id)!.result));
  const before = entry();
  c.update({
    id,
    revision: before.revision,
    sourceRevision: before.sourceRevision,
    acknowledgeClearedSource: true,
    fields: unchanged,
  });
  assert.equal(entry().revision, before.revision);
  assert.equal(entry().sourceCleared, false);
  assert.deepEqual(stored(), { ...original, warnings: [], _edited: ["summary"] });

  // An unrelated edit changes only its own field and edit history.
  c.update({
    id,
    revision: before.revision,
    fields: submittedFields(original, form.displayed, form.read()),
  });
  assert.deepEqual(stored(), {
    ...original,
    question: "A new question",
    warnings: [],
    _edited: ["question", "summary"],
  });
});
