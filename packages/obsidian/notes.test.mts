import * as assert from "node:assert/strict";
import { test } from "node:test";
import { fieldsForSync, readNote, renderNote, sameFields } from "./src/notes.ts";

test("Markdown round trips and title-only edits preserve the server's line endings", () => {
  for (const summary of ["First\r\nSecond\r\n", "First\nSecond\n"]) {
    const fields = { title: "Saved post", summary, topics: [], takeaways: [], question: "Why?" };
    const entry = {
      id: "a".repeat(32),
      revision: "first",
      url: "https://x.com/a/status/1",
      fields,
    };
    // JSON is a YAML subset. Use it for frontmatter outside the Obsidian runtime.
    const markdown = renderNote(entry, JSON.stringify);
    for (const source of [markdown, markdown.replace(/\r?\n/g, "\r\n")]) {
      const note = readNote(source, JSON.parse)!;
      const local = fieldsForSync(note.fields, fields);
      assert.ok(sameFields(local, fields));
      note.fields.title = "Revised title";
      assert.deepEqual(fieldsForSync(note.fields, fields), { ...fields, title: "Revised title" });
      note.fields.summary = "My revision";
      assert.equal(fieldsForSync(note.fields, fields).summary, "My revision");
    }
  }
});
