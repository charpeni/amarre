import type { FieldValues } from "@amarre/contracts";

export const editableFields = ["title", "summary", "topics", "takeaways", "question"] as const;

type Field = (typeof editableFields)[number];

export type FieldText = Record<Field, string>;

/** The text to assign to a field's form control through its `value` property. */
export function controlText(fields: FieldValues, key: Field): string {
  const value = fields[key];
  return Array.isArray(value) ? value.join("\n") : value;
}

/**
 * A form control can change text it is given. A single-line input drops line breaks and a
 * textarea rewrites CRLF. Compare each control with the text it displayed when the form
 * opened, and return the server's own value for every control the reader left alone.
 */
export function submittedFields(
  original: FieldValues,
  displayed: FieldText,
  current: FieldText,
): FieldValues {
  const lines = (text: string) =>
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const untouched = (key: Field) => current[key] === displayed[key];
  return {
    title: untouched("title") ? original.title : current.title,
    summary: untouched("summary") ? original.summary : current.summary,
    topics: untouched("topics") ? original.topics : lines(current.topics),
    takeaways: untouched("takeaways") ? original.takeaways : lines(current.takeaways),
    question: untouched("question") ? original.question : current.question,
  };
}
