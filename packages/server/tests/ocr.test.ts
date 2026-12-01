import assert from "node:assert/strict";
import { test } from "node:test";
import { readScreenText } from "#server/analysis";

function group(attachmentId: string, length: number) {
  return {
    attachmentId,
    paths: Array.from({ length }, (_, i) => attachmentId + "-" + i),
    partial: false,
  };
}

test("the OCR budget covers later attachments and samples across video durations", async () => {
  const groups = [group("one", 12), group("two", 12), group("three", 1)];
  const { evidence, warnings } = await readScreenText(groups, async (paths) => {
    assert.equal(paths.length, 16);
    assert.deepEqual(paths.slice(0, 3), ["one-0", "two-0", "three-0"]);
    assert.ok(paths.includes("one-11") && paths.includes("two-11"));
    return { stdout: paths.map((p, index) => JSON.stringify({ index, lines: [p] })).join("\n") };
  });
  assert.deepEqual(
    evidence.map((e) => [e.attachmentId, e.partial]),
    [
      ["one", true],
      ["two", true],
      ["three", false],
    ],
  );
  assert.ok(warnings.some((w) => w.includes("16 frames")));
});

test("a killed OCR worker keeps complete readings, flags incomplete clips and omits empty text", async (t) => {
  const logs = t.mock.method(console, "error", () => {});
  const groups = [
    group("complete", 1),
    group("incomplete", 2),
    group("blank", 1),
    group("absent", 1),
  ];
  const { evidence, warnings } = await readScreenText(groups, async () => {
    throw Object.assign(new Error("private worker details"), {
      stdout: [
        '{"index":0,"lines":["Read first"]}',
        '{"index":1,"lines":["Read second"]}',
        '{"index":2,"lines":[]}',
        '{"index":4,"lin',
      ].join("\n"),
    });
  });
  assert.deepEqual(evidence, [
    { kind: "On-screen text", attachmentId: "complete", text: "Read first", partial: false },
    { kind: "On-screen text", attachmentId: "incomplete", text: "Read second", partial: true },
  ]);
  assert.ok(warnings.some((w) => w.includes("Retry")));
  assert.equal(logs.mock.callCount(), 2);
  assert.ok(!JSON.stringify(logs.mock.calls.map((c) => c.arguments)).includes("private"));
});

test("successful blank frames are distinct from failed frames", async () => {
  const result = await readScreenText([group("blank", 1)], async () => ({
    stdout: '{"index":0,"lines":[]}',
  }));
  assert.deepEqual(result, { evidence: [], warnings: [] });
});
