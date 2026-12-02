export interface Evidence {
  kind: string;
  text: string;
  attachmentId?: string;
  partial?: boolean;
}

/** The five editable fields shared by the web editor and Obsidian. */
export interface FieldValues {
  title: string;
  summary: string;
  topics: string[];
  takeaways: string[];
  question: string;
}

export interface SyncDocument {
  id: string;
  revision: string;
  url: string;
  fields: FieldValues;
}
