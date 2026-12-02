import { topicGraph, type Note } from "./knowledge.js";
import { broadTags, broadTagName, mapTopics } from "./broad-tags.js";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => entities[c]);

export function noteTags(topics: string[]) {
  const areas = broadTags(topics);
  const specific = mapTopics(topics).filter((topic) => !broadTagName(topic));
  return (
    '<div class="tags">' +
    areas
      .map(
        (area) =>
          '<button class="broad-tag" data-area="' +
          esc(area) +
          '" aria-label="Explore broad tag: ' +
          esc(area) +
          '">' +
          esc(area) +
          "</button>",
      )
      .join("") +
    specific
      .map(
        (topic) =>
          '<button data-topic="' + esc(topic.toLowerCase()) + '">' + esc(topic) + "</button>",
      )
      .join("") +
    "</div>"
  );
}

type Point = [number, number];

const layout: Record<string, Point> = {
  memory: [61, 82],
  learning: [159, 106],
  design: [333, 104],
  attention: [266, 48],
  systems: [117, 172],
  habits: [252, 154],
  creativity: [118, 38],
};

export function graph(
  notes: ReadonlyArray<Pick<Note, "id" | "title" | "topics">>,
  { mini = false, selected = "" } = {},
) {
  const model = topicGraph(notes);
  let all = model.topics;
  if (selected) {
    const linked = new Set(
      notes
        .filter((n) => n.topics.some((t) => t.toLowerCase() === selected))
        .flatMap((n) => n.topics.map((t) => t.toLowerCase())),
    );
    all = all.filter((t) => linked.has(t.key));
    all.sort((a, b) => Number(b.key === selected) - Number(a.key === selected));
  }
  const topics = all.slice(0, mini ? 8 : 24),
    where = new Map<string, Point>();
  const useLayout = topics.every((t) => Object.hasOwn(layout, t.key)) && !selected;
  const w = 400,
    h = 212;
  topics.forEach((t, i) => {
    const angle = (i / Math.max(1, topics.length)) * Math.PI * 2 - 1.65;
    const pos: Point = useLayout
      ? layout[t.key]
      : topics.length === 1
        ? [200, 100]
        : [200 + Math.cos(angle) * 133, 96 + Math.sin(angle) * 68];
    if (selected && t.key === selected) where.set(t.key, [200, 103]);
    else where.set(t.key, pos);
  });
  const edges: string[] = [],
    selectedEdges: string[] = [],
    saves: string[] = [],
    nodes: string[] = [];
  const shown = notes
    .filter(
      (n) =>
        n.topics.some((t) => where.has(t.toLowerCase())) &&
        (!selected || n.topics.some((t) => t.toLowerCase() === selected)),
    )
    .slice(0, mini ? 12 : 45);

  function addEdge([x1, y1]: Point, [x2, y2]: Point, kind: string, active: boolean) {
    const layer = active ? selectedEdges : edges;
    layer.push(
      `<line class="map-edge ${kind}${active ? " is-selected" : ""}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`,
    );
  }

  shown.forEach((note, i) => {
    const keys = note.topics.map((t) => t.toLowerCase()).filter((k) => where.has(k));
    const points = keys.map((k) => where.get(k)!);
    const x = Math.max(
      12,
      Math.min(
        w - 12,
        points.reduce((sum, p) => sum + p[0], 0) / points.length + Math.cos(i * 2.8) * 24,
      ),
    );
    const y = Math.max(
      12,
      Math.min(
        h - 15,
        points.reduce((sum, p) => sum + p[1], 0) / points.length + Math.sin(i * 2.8) * 29,
      ),
    );
    keys.forEach((key) => addEdge([x, y], where.get(key)!, "note-edge", key === selected));
    const attrs = mini
      ? ""
      : `role="button" tabindex="0" data-note="${esc(note.id)}" aria-label="Open ${esc(note.title)}"`;
    saves.push(`<g ${attrs} class="map-save"><title>${esc(note.title)}</title>
      <circle cx="${x}" cy="${y}" r="10" fill="transparent"/>
      <rect class="save-mark" x="${x - 3.5}" y="${y - 3.5}" width="7" height="7" rx="1"/></g>`);
  });

  for (const { pair } of model.edges) {
    const from = where.get(pair[0]),
      to = where.get(pair[1]);
    if (from && to) addEdge(from, to, "topic-edge", pair.includes(selected));
  }
  for (const topic of topics) {
    const [x, y] = where.get(topic.key)!,
      radius = 7 + Math.min(topic.count * 1.5, 6);
    const active = topic.key === selected;
    const attrs = mini
      ? ""
      : `role="button" tabindex="0" data-topic="${esc(topic.key)}" aria-pressed="${active}" aria-label="Explore ${esc(topic.name)}"`;
    const label = topic.name.length > 17 ? topic.name.slice(0, 16) + "…" : topic.name;
    nodes.push(`<g ${attrs} class="graph-node${active ? " is-selected" : ""}"><title>${esc(topic.name)} · ${topic.count} saves</title>
      <circle cx="${x}" cy="${y}" r="${radius + 4}" fill="transparent"/>
      <circle class="topic-mark" cx="${x}" cy="${y}" r="${radius}"/>
      <text x="${x}" y="${y + radius + 15}" text-anchor="middle">${esc(label)}</text></g>`);
  }
  const name = mini
    ? 'aria-hidden="true"'
    : 'role="group" aria-label="Knowledge map. Select a topic or a save to explore."';
  return `<svg viewBox="0 0 ${w} ${h}" class="network" ${name}>${edges.join("")}${selectedEdges.join("")}${saves.join("")}${nodes.join("")}</svg>`;
}
