// The summary providers put their category and specific concepts in the same editable topic list.
// Match complete tags so, for example, Software Design and Product Design stay distinct.
const families = {
  Frontend: ["Front-end", "Front end", "Web development", "CSS", "HTML", "React", "Vue", "Svelte"],
  Design: [
    "Product Design",
    "Visual Design",
    "Graphic Design",
    "Motion Design",
    "Interaction Design",
    "UI",
    "UX",
    "Typography",
    "Kinetic typography",
    "Parallax",
  ],
  "Models & ML": [
    "Machine Learning",
    "Model evaluation",
    "Model comparison",
    "Model training",
    "Fine-tuning",
    "Model quantization",
    "Model architecture",
    "Inference optimization",
    "Transcription accuracy",
    "Word error rate",
  ],
  Engineering: [
    "Software Engineering",
    "Software Design",
    "Systems",
    "Developer Tools",
    "Developer tooling",
    "Backend",
    "Testing",
    "Vitest",
    "Code review",
    "Refactoring",
    "Debugging",
  ],
  Data: ["Data Engineering", "Data Science", "Databases", "Analytics"],
  Security: ["Cybersecurity", "Application Security", "Information Security", "Security Research"],
  Hardware: ["Electronics", "Embedded Systems"],
};

const lookup = new Map<string, string>();
const broadNames = new Map(
  [...Object.keys(families), "Other"].map((name) => [name.toLowerCase(), name]),
);

export function broadTagName(topic: string) {
  return broadNames.get(topic.trim().toLowerCase());
}

for (const [name, aliases] of Object.entries(families))
  for (const tag of [name, ...aliases]) lookup.set(tag.toLowerCase(), name);

export function broadTags(topics: readonly string[]): string[] {
  const names = new Set<string>();
  for (const topic of topics) {
    const name = lookup.get(topic.trim().toLowerCase());
    if (name) names.add(name);
  }
  return names.size ? [...names] : ["Other"];
}

const genericAI = new Set(["ai", "artificial intelligence", "ai & machine learning"]);
const aiTopics = new Set([
  "llm",
  "llms",
  "prompt engineering",
  "prompting",
  "claude code",
  "chatgpt",
  "codex",
  "whisper",
  "qwen",
]);

export function hasAITopic(topics: readonly string[]): boolean {
  return topics.some((topic) => {
    const key = topic.trim().toLowerCase();
    return genericAI.has(key) || aiTopics.has(key) || lookup.get(key) === "Models & ML";
  });
}

// These labels are for browsing. The editor and Obsidian keep the original saved topics.
export function mapTopics(topics: readonly string[]): string[] {
  const labels = topics.filter((topic) => !genericAI.has(topic.trim().toLowerCase()));
  if (hasAITopic(topics)) labels.push("AI");
  return labels;
}
