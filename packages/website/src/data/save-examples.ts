export interface SaveExample {
  video?: {
    seconds: number;
    levels: number[];
    transcript: string;
    frameText: string;
  };
  word: string;
  subject: string;
  author: string;
  handle: string;
  postId: string;
  postText: string;
  excerpt?: boolean;
  lang?: string;
  when: string;
  title: string;
  takeaway: string;
  draft: { title: string; summary: string; topics: string[] };
  evidence: string;
  later: string;
  topic: string;
  related: string;
  question: string;
}

export const examples: SaveExample[] = [
  {
    word: "prompt",
    subject: "Writing more ambitious prompts",
    author: "lauren",
    handle: "poteto",
    postId: "2126754224843473374",
    postText: "your prompts should feel a little delusional",
    excerpt: true,
    draft: {
      title: "Delusional Engineering Prompts",
      summary:
        "Crafting prompts that feel overly ambitious to encourage rapid progress and innovation.",
      topics: ["Software Design"],
    },
    when: "You come across @poteto’s prompts between meetings. You want to try one the next time you work on a slow build.",
    title: "Give a coding agent a bigger target",
    takeaway:
      "Try asking for a 100× speedup, or ask the agent to turn past bug fixes into property tests.",
    evidence: "turn every bug we've ever fixed into a property test",
    later: "The build is slow. What was that prompt?",
    topic: "Prompt design",
    related: "Give an agent a test for success",
    question: "Find the post I saved about ambitious prompts. What did it suggest asking for?",
  },
  {
    word: "skill",
    subject: "Untangling a codebase",
    author: "maze 🎄",
    handle: "mazeincoding",
    postId: "2118378945557004477",
    postText: "introducing /untangle-codebase",
    excerpt: true,
    video: {
      seconds: 23,
      levels: [
        24, 21, 0, 75, 37, 49, 56, 62, 74, 38, 14, 24, 16, 14, 43, 33, 24, 31, 24, 24, 0, 100, 83,
        24, 1, 22, 22, 0, 7, 23, 18, 25, 0, 0, 24, 0,
      ],
      transcript: "[Music]",
      frameText: "This tests a feature you deleted.",
    },
    when: "You spot a skill for cleaning up messy code. You want it handy the next time you tackle a refactor.",
    draft: {
      title: "Untangle Codebase",
      summary: "The post introduces a tool or method to simplify and clean up messy codebases.",
      topics: [
        "Software Design",
        "untangle-codebase",
        "codebase",
        "leaky abstractions",
        "copy paste",
      ],
    },
    title: "Try /untangle-codebase on the next refactor",
    takeaway:
      "Look for duplicate code, leaky abstractions and wrappers that add little. The clip also shows a test for a feature that was deleted.",
    evidence: "introducing /untangle-codebase",
    later: "Time to refactor. What was that skill?",
    topic: "Refactoring",
    related: "When to remove a wrapper",
    question: "What was the skill I saved for cleaning up a messy codebase?",
  },
];

export const postUrl = (example: SaveExample) =>
  `https://x.com/${example.handle}/status/${example.postId}`;
