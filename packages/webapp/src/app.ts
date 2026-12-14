import "./painting.js";
import { originalTweet } from "./tweet.js";
import { Picker, picker } from "./picker.js";
import { notesKey, readStoredValue } from "./storage.js";
import { watchPairing } from "./session.js";
import {
  setupField,
  capture,
  savePost,
  refresh as refreshField,
  fieldView,
  updateFieldList,
  fieldNotes,
  fieldRecords,
  currentEntries,
  searchResults,
  collectionStatus,
  entryDetail,
  isLocalApp,
} from "./field.js";
import { attachReader, readerControls } from "./reader.js";
import {
  parseLibrary,
  postURL,
  urlKey,
  topicsFrom,
  suggestedTopics,
  makeNote,
  randomId,
  mergeBrowserNote,
  cleanupCandidates,
  importMessages,
  topicGraph,
} from "./knowledge.js";
import { vaultFiles, zipFiles, download } from "./vault.js";
import { icon, slackLogo, obsLogo } from "./icons.js";
import { esc, graph, noteTags } from "./graph.js";
import { broadTags, broadTagName, mapTopics } from "./broad-tags.js";

import { element, errorMessage } from "./dom.js";
import type { Note, PostLink } from "./knowledge.js";
import type { ReaderForm } from "./reader.js";

interface ReviewSession {
  ids: string[];
  index: number;
  revealed: boolean;
  remembered: number;
}

const embeddedImages: Record<string, string> = JSON.parse(
  document.getElementById("embedded-images")?.textContent || "{}",
);
const imageURL = (name: string) => embeddedImages[name] || "./assets/" + name;
const main = element("#main"),
  dialog = element<HTMLDialogElement>("#dialog"),
  modal = element("#modal");

let notes: Note[] = [],
  q = "",
  filter = "All sources",
  sort = "Recent first",
  selectedTopic = "",
  selectedArea = "",
  session: ReviewSession | null = null,
  toastTimer: number | undefined,
  editing: string | null = null,
  editingBase: Note | undefined,
  displayedFields: FormData | undefined,
  view: keyof typeof pages = "desk";
let persistenceProblem = false;
try {
  notes = parseLibrary(readStoredValue(notesKey));
} catch {
  persistenceProblem = true;
}

function persist(next = notes) {
  try {
    localStorage.setItem(notesKey, JSON.stringify(next));
    notes = next;
    persistenceProblem = false;
    return true;
  } catch {
    persistenceProblem = true;
    notify("Browser storage is unavailable. Export your notes to keep a copy.");
    return false;
  }
}

function notify(msg: string, undo?: () => void) {
  const el = element("#toast");
  el.textContent = msg;
  if (undo) {
    const button = document.createElement("button");
    button.textContent = "Undo";
    button.onclick = () => {
      button.disabled = true;
      undo();
    };
    el.append(button);
  }
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => {
      el.classList.remove("show");
      el.replaceChildren();
    },
    undo ? 10000 : 4200,
  );
}

function endReads() {
  modal.querySelector<ReaderForm>("form")?.cancelReader?.();
  modal.querySelector("amarre-tweet")?.remove();
}

dialog.addEventListener("close", () => {
  if (!dialog.open) endReads();
});

function openModal(content: string, layout?: "note") {
  endReads();
  dialog.classList.toggle("note-dialog", layout === "note");
  modal.innerHTML =
    '<button class="icon-btn modal-close" data-action="close" aria-label="Close dialog">' +
    icon("close") +
    "</button>" +
    content;
  dialog.setAttribute("aria-labelledby", "modal-title");
  if (!dialog.open) dialog.showModal();
  modal.scrollTop = 0;
}

function dismissDialog() {
  endReads();
  dialog.close();
  editing = null;
  displayedPost = undefined;
}

function close() {
  if (!fieldPostId()) return dismissDialog();
  const depth = history.state?.fieldPostDepth;
  if (Number.isSafeInteger(depth) && depth > 0) {
    history.go(-depth);
  } else {
    history.replaceState(null, "", "#field");
    followLocation();
  }
}

dialog.addEventListener("cancel", (e) => {
  if (fieldPostId()) {
    e.preventDefault();
    close();
  }
});
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) close();
});
const plural = (n: number, s: string) => n + " " + s + (n === 1 ? "" : "s");
const libraryNotes = () => [...notes, ...fieldNotes(true)];
const mapNotes = () => (isLocalApp ? [...fieldNotes(), ...notes.filter((n) => !n.sample)] : notes);
const ordered = () => libraryNotes().sort((a, b) => b.created - a.created);
const reviewPrefix = "amarre.review.v1.";

type Progress = Pick<Note, "due" | "repetitions">;

const fieldProgress = new Map<string, Progress>();

function reviewNotes() {
  const captured = fieldNotes().map((note) => {
    if (!fieldProgress.has(note.id)) {
      fieldProgress.set(note.id, { due: 0, repetitions: 0 });
      try {
        const progress = JSON.parse(localStorage.getItem(reviewPrefix + note.id) || "null");
        if (progress && Number.isFinite(progress.due) && Number.isInteger(progress.repetitions))
          fieldProgress.set(note.id, progress);
      } catch {}
    }
    return { ...note, ...fieldProgress.get(note.id) };
  });
  return [...notes, ...captured].filter((note) => note.body && note.question);
}

const due = () =>
  reviewNotes()
    .filter((note) => note.due <= Date.now())
    .sort((a, b) => a.due - b.due || b.created - a.created);
const sourceIcon = (n: Note) => icon(n.source === "Instagram" ? "instagram" : "x", 15);

function art(n: Note) {
  return Number.isInteger(n.cover)
    ? '<img class="cover" src="' + imageURL("cover-" + n.cover + ".webp") + '" alt="">'
    : '<span class="cover cover-fallback ' +
        (n.source === "X" ? "cool" : "") +
        '">' +
        icon(n.source === "X" ? "x" : "instagram", 30) +
        "</span>";
}

function noteRow(n: Note, match = "") {
  return (
    '<button class="note-row" data-note="' +
    esc(n.id) +
    '">' +
    art(n) +
    '<span class="note-copy"><span class="source-meta">' +
    sourceIcon(n) +
    esc(n.source) +
    '<span class="metadot">·</span><span class="source-topic">' +
    esc(n.state && n.state !== "Ready" ? n.state : n.topics[0] || "Unsorted") +
    '</span></span><span class="note-title">' +
    esc(n.title) +
    "</span>" +
    (match ||
      '<span class="note-desc">' +
        esc(
          n.summary || (n.field ? n.url : "Add the post text or a takeaway to review this save."),
        ) +
        "</span>") +
    '</span><span class="row-out">' +
    icon("chevron", 15) +
    "</span></button>"
  );
}

function sectionHead(title: string, end = "") {
  return '<div class="section-head"><h2>' + title + "</h2>" + end + "</div>";
}

function nav() {
  const entries = [
    ...(isLocalApp ? [["field", "archive", "Field guide"]] : []),
    ["desk", "deskNav", "Learning desk"],
    ["library", "library", "Library"],
    ["map", "map", "Knowledge map"],
  ];
  element("#nav").innerHTML = entries
    .map(
      ([id, ic, label]) =>
        '<a href="#' +
        id +
        '" ' +
        (view === id || (view === "review" && id === "desk") ? 'aria-current="page"' : "") +
        ">" +
        icon(ic, 17) +
        "<span>" +
        label +
        "</span></a>",
    )
    .join("");
}

function pageTitle(title: string, desc: string, aside = "") {
  return (
    '<div class="page-title"><div><h1>' +
    title +
    "</h1><p>" +
    desc +
    "</p></div>" +
    aside +
    "</div>"
  );
}

function connectionPanel() {
  return (
    '<section class="connections">' +
    sectionHead("Connections") +
    '<button class="connection" data-action="import"><span class="app-icon">' +
    slackLogo +
    "</span><span><strong>Slack</strong><small>Import saved posts</small></span>" +
    icon("chevron", 15) +
    '</button><button class="connection" ' +
    (isLocalApp ? 'data-field="obsidian"' : 'data-action="export"') +
    '><span class="app-icon">' +
    obsLogo +
    "</span><span><strong>Obsidian</strong><small>" +
    (isLocalApp ? "Sync your field guide" : "Export linked notes") +
    "</small></span>" +
    icon("chevron", 15) +
    "</button></section>"
  );
}

function desk() {
  const n = Math.min(3, due().length),
    learnable = reviewNotes().length > 0,
    saved = ordered(),
    mapPreview = mapNotes().map((n) => ({ id: n.id, title: n.title, topics: broadTags(n.topics) })),
    topics = topicGraph(mapPreview).topics;
  const date = new Intl.DateTimeFormat("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date());
  const action = n ? "review" : learnable ? "library" : "new";
  return (
    pageTitle(
      "Learning desk",
      "Revisit your saved ideas and follow the connections.",
      '<div class="today">' + icon("cal", 16) + esc(date) + "</div>",
    ) +
    '<section class="practice-banner"><div class="banner-text"><span class="eyebrow">' +
    icon("cards", 16) +
    " DAILY REVIEW</span><h2>" +
    (n ? "Put your memory to work." : "You’re all caught up.") +
    "</h2><p>" +
    (n
      ? "Recall " + plural(n, "idea") + " from your library in a short review session."
      : learnable
        ? "Explore your library while your next review takes shape."
        : "Add your first takeaway to start a review session.") +
    '</p><div class="banner-actions"><button class="primary" data-action="' +
    action +
    '">' +
    (n ? "Start review" : learnable ? "Browse library" : "Save a post") +
    (n ? icon("cards", 16) : "") +
    "</button>" +
    (n ? '<span class="duration">' + icon("clock", 15) + " About " + n + " min</span>" : "") +
    '</div></div><div class="hero-art"><img src="' +
    imageURL("reading-desk.webp") +
    '" alt="An engraved stack of books with a coffee cup and an olive branch"></div></section>' +
    '<div class="desk-columns"><section class="recent">' +
    sectionHead(
      "Recent saves",
      '<a class="text-link" href="#library">View library ' + icon("chevron", 15) + "</a>",
    ) +
    '<div class="note-list">' +
    (saved
      .slice(0, 5)
      .map((note) => noteRow(note))
      .join("") ||
      collectionStatus() ||
      empty(
        "Your library is ready",
        "Save a post to add your first learning.",
        "new",
        "Save a post",
      )) +
    '</div></section><aside><section class="map-card"><div class="map-heading"><span class="card-ico">' +
    icon("map", 19) +
    '</span><h2>Knowledge map</h2><a href="#map" class="icon-btn" aria-label="Explore knowledge map">' +
    icon("open", 17) +
    '</a></div><p>See how your ideas connect.</p><a href="#map" class="graph-preview" aria-label="Open your knowledge map">' +
    graph(mapPreview, { mini: true }) +
    '</a><div class="map-footer"><span><b class="dot topic-dot"></b>' +
    plural(topics.length, "broad tag") +
    '</span><span><b class="dot note-dot"></b>' +
    plural(mapPreview.length, "linked save") +
    "</span></div></section>" +
    connectionPanel() +
    "</aside></div>"
  );
}

function empty(title: string, desc: string, action?: string, label?: string) {
  return (
    '<div class="empty">' +
    icon("deskNav", 29) +
    "<h3>" +
    title +
    "</h3><p>" +
    desc +
    "</p>" +
    (action
      ? '<button class="secondary" data-action="' + action + '">' + label + "</button>"
      : "") +
    "</div>"
  );
}

function libraryResults() {
  const saved = ordered();
  const status = collectionStatus();
  if (!saved.length && status) return status;
  const { list, status: searchStatus } = searchResults(
    saved.filter((n) => filter === "All sources" || n.source === filter),
    q,
  );
  if (sort === "Title A–Z") list.sort((a, b) => a.entry.title.localeCompare(b.entry.title));
  if (sort === "Oldest first") list.sort((a, b) => a.entry.created - b.entry.created);
  if (!list.length && searchStatus) return status + searchStatus;
  return (
    status +
    searchStatus +
    '<div class="results-meta">' +
    plural(list.length, "save") +
    '</div><div class="note-list">' +
    (saved.length === 0
      ? empty(
          "Your library is empty",
          "Save a post to start your collection.",
          "new",
          "Save a post",
        )
      : list.map(({ entry, match }) => noteRow(entry, match)).join("") ||
        empty(
          "No matching saves",
          "Try another search or source.",
          "clear-filters",
          "Clear filters",
        )) +
    "</div>"
  );
}

function library() {
  return (
    pageTitle(
      "Library",
      "Your saved posts, takeaways, and source links.",
      '<button class="secondary" data-action="import">' + slackLogo + " Import from Slack</button>",
    ) +
    '<div class="library-tools"><label class="search-field">' +
    icon("search") +
    '<input aria-label="Search your library" id="search" type="search" placeholder="Search notes, topics, and ideas" value="' +
    esc(q) +
    '"></label>' +
    picker(
      "source-filter",
      "Filter by source",
      ["All sources", "Instagram", "X"].map((value) => ({ value, label: value })),
      filter,
    ) +
    picker(
      "sort",
      "Sort saves",
      ["Recent first", "Oldest first", "Title A–Z"].map((value) => ({ value, label: value })),
      sort,
    ) +
    '</div><section id="results">' +
    libraryResults() +
    "</section>"
  );
}

function mapView() {
  const mapped = mapNotes().map((note) => ({ ...note, topics: mapTopics(note.topics) }));
  const groups = new Map<string, Note[]>();
  for (const note of mapped) {
    for (const area of broadTags(note.topics)) {
      const group = groups.get(area);
      if (group) group.push(note);
      else groups.set(area, [note]);
    }
  }
  const area = groups.has(selectedArea) ? selectedArea : "";
  const scoped = area ? groups.get(area)! : mapped;
  const { topics } = topicGraph(scoped);
  const specific = topics.filter((t) => !broadTagName(t.name));
  const sel = specific.find((t) => t.key === selectedTopic);
  const links = scoped
    .filter((n) => !sel || n.topics.some((t) => t.toLowerCase() === sel.key))
    .sort((a, b) => b.created - a.created);
  const rows = area
    ? specific.map((t) => ({ name: t.name, key: t.key, count: t.count }))
    : [...groups].map(([name, saves]) => ({ name, key: name, count: saves.length }));
  rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const heading =
    area || sel
      ? '<button class="map-back" data-area="">Broad tags</button>' +
        (area
          ? " / " +
            (sel
              ? '<button class="map-back" data-area="' + esc(area) + '">' + esc(area) + "</button>"
              : esc(area))
          : "") +
        (sel ? " / " + esc(sel.name) : "")
      : "Broad tags";
  return (
    pageTitle(
      "Knowledge map",
      "Explore the topics that connect your saved ideas.",
      '<button class="secondary" ' +
        (isLocalApp ? 'data-field="obsidian"' : 'data-action="export"') +
        ">" +
        obsLogo +
        (isLocalApp ? " Sync with Obsidian" : " Export to Obsidian") +
        "</button>",
    ) +
    '<div class="map-workspace"><section class="large-map"><div class="map-toolbar broad-toolbar"><span>' +
    icon("map") +
    "<span>" +
    heading +
    "</span></span>" +
    (specific.length
      ? picker(
          "topic-select",
          area ? "Find a topic in " + area : "Find a topic",
          [
            { value: "", label: "Find a topic" },
            ...specific.map((t) => ({ value: t.key, label: t.name })),
          ],
          sel?.key ?? "",
        )
      : "") +
    "</div>" +
    (!mapped.length
      ? empty(
          "Your map starts with a topic",
          "Capture your first post or add a topic to a personal note.",
        )
      : sel
        ? '<div class="map-inner">' +
          graph(links, { selected: sel.key }) +
          '</div><div class="map-footer"><span><b class="dot topic-dot"></b>Topic</span><span><b class="dot note-dot"></b>Saved note</span></div>'
        : rows.length
          ? '<ul class="map-tag-index">' +
            rows
              .map(
                (row) =>
                  "<li><button data-" +
                  (area ? "topic" : "area") +
                  '="' +
                  esc(row.key) +
                  '"><span>' +
                  esc(row.name) +
                  "</span><small>" +
                  plural(row.count, "save") +
                  "</small>" +
                  icon("chevron", 15) +
                  "</button></li>",
              )
              .join("") +
            "</ul>"
          : '<p class="map-no-topics">No narrower topics yet.</p>') +
    '</section><section class="related"><h2>' +
    esc(sel?.name || area || "Recent saves") +
    "</h2><p>" +
    plural(links.length, "save") +
    "</p>" +
    links
      .map(
        (n) =>
          '<button data-note="' +
          esc(n.id) +
          '">' +
          art(n) +
          "<span>" +
          esc(n.title) +
          "</span>" +
          icon("chevron", 14) +
          "</button>",
      )
      .join("") +
    "</section></div>"
  );
}

function noteDetail(id: string) {
  if (fieldRecords().some((e) => e.id === id)) return entryDetail(id);
  const n = notes.find((x) => x.id === id);
  if (!n) return;
  const tweet = originalTweet(n);
  openModal(
    '<div class="detail-head">' +
      art(n) +
      '<div class="source-meta">' +
      sourceIcon(n) +
      esc(n.source) +
      (n.author ? " · @" + esc(n.author) : "") +
      (n.sample ? " · Starter note" : " · Saved post") +
      '</div><h2 id="modal-title">' +
      esc(n.title) +
      "</h2>" +
      (view === "field"
        ? '<p class="entry-status">Status: <strong>Saved in this browser</strong></p>'
        : "") +
      noteTags(n.topics) +
      "</div>" +
      tweet +
      '<div class="detail-body"><h3>Key idea</h3><p class="preline">' +
      esc(n.body || "Add the caption or your takeaway to turn this link into a review question.") +
      "</p>" +
      (n.practice ? "<h3>Put it into practice</h3><p>" + esc(n.practice) + "</p>" : "") +
      (n.body
        ? '<div class="question-box">' +
          icon("cards") +
          "<div><small>RECALL QUESTION</small><p>" +
          esc(n.question) +
          "</p></div></div>"
        : "") +
      '</div><div class="modal-actions"><button class="secondary" data-edit="' +
      esc(id) +
      '">' +
      icon("edit", 15) +
      " Edit note</button>" +
      (n.url && !tweet
        ? '<a class="text-link" target="_blank" rel="noopener noreferrer" href="' +
          esc(n.url) +
          '">Original post ' +
          icon("open", 14) +
          "</a>"
        : "") +
      "</div>",
    "note",
  );
}

function noteForm(n?: Note) {
  editing = n?.id || null;
  editingBase = n && structuredClone(n);
  const val = (k: keyof Note) => esc(n?.[k] || "");
  openModal(
    '<span class="modal-icon">' +
      icon(n ? "edit" : "save", 22) +
      '</span><h2 id="modal-title">' +
      (n ? "Edit note" : "Save a post") +
      '</h2><p class="intro">Paste a post link, review its text, and save it to your library.</p><form id="note-form">' +
      (!n?.sample
        ? '<label>Post link<input name="url" type="url" placeholder="Instagram or X post URL" value="' +
          val("url") +
          '" required></label>'
        : "") +
      (!n?.sample ? readerControls() : "") +
      '<label>Title <span class="optional">(optional)</span><input name="title" maxlength="160" value="' +
      val("title") +
      '" placeholder="Give this idea a name"></label><label>Caption or takeaway<textarea name="body" rows="3" placeholder="What do you want to remember?">' +
      val("body") +
      '</textarea></label><label>Topics <span class="optional">(comma-separated)</span><input name="topics" value="' +
      esc(n?.topics.join(", ") || "") +
      '" placeholder="e.g. Learning, Attention"></label><details class="custom-question" ' +
      (n ? "open" : "") +
      '><summary>Review question</summary><label class="sr-only" for="question">Review question</label><input name="question" id="question" value="' +
      val("question") +
      '" placeholder="What should your future self recall?"></details><p class="form-error" role="alert"></p><div class="modal-actions"><button class="primary" type="submit">' +
      (n ? "Save changes" : "Save post") +
      '</button><button class="quiet" type="button" data-action="close">Cancel</button>' +
      (n ? '<button type="button" class="remove-link" data-action="remove">Remove</button>' : "") +
      "</div></form>",
    n ? "note" : undefined,
  );
  const form = element<ReaderForm>("#note-form");
  if (n) element<HTMLTextAreaElement>("[name=body]", form).value = n.body;
  displayedFields = n ? new FormData(form) : undefined;
  attachReader(form, n);
}

function importer() {
  openModal(
    '<span class="modal-icon">' +
      slackLogo +
      '</span><h2 id="modal-title">Import from Slack</h2><p class="intro">Paste your Slack messages or choose an export. Amarre extracts each Instagram or X post link and ignores the surrounding conversation.</p><form id="import-form"><label>Messages<textarea name="messages" rows="6" placeholder="Paste your Instagram and X links here…"></textarea></label><label class="file-label">' +
      icon("file", 17) +
      ' Choose a JSON or text file<input id="import-file" type="file" accept=".json,.txt,application/json,text/plain"></label><p class="form-error" role="alert"></p><div id="import-preview"></div><div class="modal-actions"><button class="primary" type="submit">Preview import</button><button class="quiet" type="button" data-action="close">Cancel</button></div></form>',
  );
}

function previewSlackImport(form: ReaderForm, links: PostLink[]) {
  if (!links.length) throw Error("No Instagram post, reel, or X status links were found.");
  const existing = new Set((isLocalApp ? fieldRecords() : notes).map((n) => urlKey(n.url)));
  const keys = new Set(links.map((link) => urlKey(link.url)));
  // Older Slack imports and manual notes share the same browser format. Only replace
  // copies the user saw at preview, and only if they still have the same contents.
  const copies = isLocalApp ? notes.filter((n) => keys.has(urlKey(n.url))) : [];
  const originals = new Map(copies.map((n) => [n.id, JSON.stringify(n)]));
  const newLinks = links.filter((link) => !existing.has(urlKey(link.url)));
  if (!newLinks.length && !copies.length) throw Error("These posts are already in your library.");

  const preview = element("#import-preview", form);
  const alreadySaved = links.length - newLinks.length;
  preview.innerHTML = `<div class="import-summary"><strong>${plural(newLinks.length, "new post")}</strong>
    ${alreadySaved ? `<p>${plural(alreadySaved, "post")} already saved.</p>` : ""}
    <details open><summary>Review ${plural(links.length, "link")}</summary><ul>${links.map((link) => "<li>" + esc(link.url) + "</li>").join("")}</ul></details>
    ${copies.length ? `<label class="read-option"><input type="checkbox" name="replaceCopies"> Review ${plural(copies.length, "matching browser note")} for removal after import</label><p class="hint">Matching notes can include ones you wrote by hand. Removing them also removes their edits and review history.</p>` : ""}
    ${isLocalApp ? "" : '<label>Topics for all imported posts<input name="topics" placeholder="e.g. Learning, Attention"></label>'}
    <p id="import-progress" role="status"></p><button type="button" class="primary">${newLinks.length ? "Import " + plural(newLinks.length, "post") : "Update browser copies"}</button></div>`;
  const confirm = element<HTMLButtonElement>("button", preview);
  const replace = preview.querySelector<HTMLInputElement>('[name="replaceCopies"]');
  if (!newLinks.length && replace) {
    confirm.disabled = true;
    replace.onchange = () => {
      confirm.disabled = !replace.checked;
    };
  }
  const accepted = new Map<string, string>();
  const batchId = randomId();
  confirm.onclick = async () => {
    if (form.dataset.importing) return;
    if (!isLocalApp) {
      const topics = topicsFrom(element<HTMLInputElement>('[name="topics"]', preview).value);
      const current = new Set(notes.map((n) => urlKey(n.url)));
      const added = newLinks
        .filter((link) => !current.has(urlKey(link.url)))
        .map((link) => makeNote(link, "", "", topics));
      if (!persist([...added, ...notes])) return;
      close();
      location.hash = "library";
      render();
      notify("Imported " + plural(added.length, "post") + ".");
      return;
    }

    form.dataset.importing = "1";
    const controller = new AbortController();
    form.cancelReader = () => controller.abort();
    const controls = form.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement
    >('input,textarea,button:not([data-action="close"])');
    for (const control of controls) control.disabled = true;
    const error = element(".form-error", form);
    const status = element('[role="status"]', preview);
    error.textContent = "";
    // Confirm existing links too: a browser copy is eligible for removal only after
    // the server has acknowledged its URL, including on a retry.
    const batch = replace?.checked ? links : newLinks;
    let failure = "";
    for (const [index, link] of batch.entries()) {
      if (controller.signal.aborted) return;
      if (accepted.has(urlKey(link.url))) continue;
      status.textContent = "Saving " + (index + 1) + " of " + batch.length + "…";
      try {
        const saved = await savePost(link.url, batchId);
        accepted.set(urlKey(link.url), saved.id);
      } catch (ex) {
        failure ||= errorMessage(ex);
      }
    }
    if (controller.signal.aborted) return;
    await refreshField(true);
    if (controller.signal.aborted) return;
    delete form.dataset.importing;
    for (const control of controls) control.disabled = false;
    if (failure) {
      status.textContent = "";
      const remaining = batch.filter((link) => !accepted.has(urlKey(link.url)));
      error.textContent = plural(remaining.length, "link") + " still to save. " + failure;
      confirm.textContent = "Retry remaining links";
      return;
    }
    if (replace?.checked) return reviewCleanup(originals, accepted);
    close();
    location.hash = "field";
    render();
    notify(plural(batch.length, "post") + " in your Field Guide.");
  };
}

function reviewCleanup(originals: Map<string, string>, accepted: Map<string, string>) {
  openModal(`<h2 id="modal-title">Review browser notes</h2>
  <p>Only unchanged browser notes with a ready Field Guide entry can be removed. This deletes their local edits and review history.</p>
  <div id="cleanup-list"></div><p role="status" class="hint"></p>
  <div class="modal-actions"><button class="secondary" id="check-copies">Check again</button>
  <button class="secondary" id="backup-copies">Export Markdown</button>
  <button class="primary" id="remove-copies" disabled>Remove browser notes</button>
  <button class="quiet" data-action="close">Done</button></div>`);
  const list = element("#cleanup-list", modal);
  const status = element('[role="status"]', modal);
  const remove = element<HTMLButtonElement>("#remove-copies", modal);
  const backup = element<HTMLButtonElement>("#backup-copies", modal);
  const check = element<HTMLButtonElement>("#check-copies", modal);
  let reviewed: Note[] = [];

  async function review(confirm = false) {
    check.disabled = remove.disabled = backup.disabled = true;
    status.textContent = "Checking saved posts…";
    try {
      const entries = await currentEntries();
      if (!list.isConnected) return;
      if (persistenceProblem) throw Error("Browser storage unavailable.");
      const latest = parseLibrary(readStoredValue(notesKey));
      const candidates = cleanupCandidates(latest, originals, accepted, entries);
      if (confirm) {
        const ids = new Set(reviewed.map((n) => n.id));
        const ready = new Set(candidates.filter((n) => ids.has(n.id)).map((n) => n.id));
        if (ready.size && !persist(latest.filter((n) => !ready.has(n.id))))
          throw Error("Could not update browser storage.");
        for (const id of ready) originals.delete(id);
        render();
        notify("Removed " + plural(ready.size, "browser note") + ".");
      }
      reviewed = candidates.filter((n) => originals.has(n.id));
      list.innerHTML = reviewed.length
        ? "<ul>" +
          reviewed
            .map((n) => "<li><strong>" + esc(n.title) + "</strong><br>" + esc(n.url) + "</li>")
            .join("") +
          "</ul>"
        : "";
      status.textContent = originals.size
        ? plural(reviewed.length, "note") +
          " ready to remove. Unfinished, unavailable or changed copies will stay in this browser."
        : "Cleanup complete.";
      backup.disabled = remove.disabled = !reviewed.length;
    } catch (error) {
      status.textContent = errorMessage(error);
    } finally {
      check.disabled = false;
    }
  }

  check.onclick = () => review();
  backup.onclick = () => download(zipFiles(vaultFiles(reviewed)), "Amarre-browser-notes.zip");
  remove.onclick = () => review(true);
  void review();
}

function exporter() {
  openModal(
    '<span class="modal-icon">' +
      obsLogo +
      '</span><h2 id="modal-title">Export to Obsidian</h2><p class="intro">Take your learnings and their connections into your vault.</p>' +
      (notes.some((n) => n.sample)
        ? '<label class="check-row"><input type="checkbox" id="include-starters" ' +
          (!notes.some((n) => !n.sample) ? "checked" : "") +
          "> Include starter notes</label>"
        : "") +
      '<div id="export-stats"></div><ol class="export-steps"><li>Download and unzip the Markdown files.</li><li>Place the extracted folder inside your vault.</li><li>Open Graph view in Obsidian to explore the links.</li></ol><p class="hint">This is a snapshot of your library. Export again when your notes change.</p><div class="modal-actions"><button class="primary" data-action="download">' +
      icon("download", 16) +
      " Download Markdown ZIP</button></div>",
  );
  updateStats();
}

function exportNotes(entries = fieldRecords()) {
  const includeStarters = modal.querySelector<HTMLInputElement>("#include-starters")?.checked;
  return [...fieldNotes(false, entries), ...notes.filter((n) => !n.sample || includeStarters)];
}

function updateStats() {
  const ns = exportNotes();
  element("#export-stats").innerHTML =
    "<strong>" +
    plural(ns.length, "learning note") +
    "</strong> linked to <strong>" +
    plural(topicGraph(ns).topics.length, "topic") +
    "</strong>";
  element<HTMLButtonElement>('[data-action="download"]', modal).disabled = !ns.length;
}

function startReview() {
  const list = due().slice(0, 3);
  if (!list.length) {
    render();
    return;
  }
  session = { ids: list.map((n) => n.id), index: 0, revealed: false, remembered: 0 };
  if (location.hash === "#review") render();
  else location.hash = "review";
}

function review(): string {
  if (!session)
    return (
      pageTitle("Daily review", "Practice recalling the ideas in your library.") +
      empty(
        due().length ? "Ready to review" : "You’re caught up",
        due().length
          ? "Recall up to three ideas in this session."
          : "Your next questions will appear when they are due.",
        due().length ? "review" : "desk",
        due().length ? "Start review" : "Back to desk",
      )
    );
  const { ids, index, revealed } = session;
  if (index >= ids.length)
    return (
      '<div class="review-wrap"><div class="review-card complete"><span class="modal-icon">' +
      icon("check", 23) +
      "</span><h1>Review complete</h1><p>You revisited " +
      plural(ids.length, "idea") +
      " and recalled " +
      session.remembered +
      ' without help.</p><p class="hint">Ideas marked for more practice return in 10 minutes.</p><button class="primary" data-action="desk">Back to learning desk</button></div></div>'
    );
  const n = reviewNotes().find((n) => n.id === ids[index]);
  if (!n) {
    session = null;
    return review();
  }
  return (
    pageTitle("Daily review", "Try answering from memory before revealing the takeaway.") +
    '<div class="review-wrap"><section class="review-card"><div class="review-meta">' +
    icon("cards") +
    " Question " +
    (index + 1) +
    " of " +
    ids.length +
    '</div><div class="progress-track"><i style="width:' +
    ((index + 1) / ids.length) * 100 +
    '%"></i></div><div class="review-source">' +
    art(n) +
    "<span>" +
    esc(n.title) +
    "</span></div><h2>" +
    esc(n.question) +
    "</h2>" +
    (revealed
      ? '<div class="answer"><small>KEY IDEA</small><p class="preline">' +
        esc(n.body) +
        '</p></div><div class="grade"><button class="secondary" data-grade="again">Practice again</button><button class="primary" data-grade="remembered">' +
        icon("check", 16) +
        " I remembered</button></div>"
      : '<button class="primary" data-action="reveal">Reveal takeaway</button>') +
    "</section></div>"
  );
}

const pages = {
  field: { title: "Engineering field guide", content: fieldView },
  desk: { title: "Learning desk", content: desk },
  library: { title: "Library", content: library },
  map: { title: "Knowledge map", content: mapView },
  review: { title: "Daily review", content: review },
};

function availablePage(name: string): name is keyof typeof pages {
  return Object.hasOwn(pages, name) && (name !== "field" || isLocalApp);
}

let displayedPost: string | undefined;

function fieldPostId() {
  if (!isLocalApp || !location.hash.startsWith("#field/")) return;
  try {
    return decodeURIComponent(location.hash.slice("#field/".length));
  } catch {
    return;
  }
}

function showLinkedPost() {
  const id = fieldPostId();
  if (!id) return;
  const post =
    fieldRecords().find((entry) => entry.id === id) ?? notes.find((note) => note.id === id);
  if (post) {
    document.title = (post.title || post.source + " capture") + " · Amarre";
    if (displayedPost !== id) noteDetail(id);
    displayedPost = id;
  } else {
    displayedPost = undefined;
    const status = collectionStatus();
    document.title = (status ? "Saved post" : "Post unavailable") + " · Amarre";
    openModal(
      status
        ? '<h2 id="modal-title">Saved post</h2>' + status
        : '<h2 id="modal-title">Post unavailable</h2><p>This post could not be found in this collection or browser.</p>',
      "note",
    );
  }
}

function pageFromUrl() {
  const hash = location.hash.slice(1);
  return availablePage(hash) ? hash : isLocalApp ? "field" : "desk";
}

function render() {
  view = pageFromUrl();
  const root = document.documentElement;
  const fieldHome = view === "field";
  root.classList.toggle("field-home", fieldHome);
  element<HTMLMetaElement>('meta[name="theme-color"]').content = fieldHome ? "#88989a" : "#f7f6f1";
  const top = element(".top-save");
  if (view === "field") {
    delete top.dataset.action;
    top.dataset.field = "capture";
    top.innerHTML = '<span class="plus">+</span> Capture';
  } else {
    delete top.dataset.field;
    top.dataset.action = "new";
    top.innerHTML = '<span class="plus">+</span> Save a post';
  }
  nav();
  document.title = pages[view].title + " · Amarre";
  main.innerHTML =
    (persistenceProblem
      ? '<p class="storage-warning">Browser storage is unavailable. Export your notes before closing this tab.</p>'
      : "") + pages[view].content();
}

function followLocation() {
  if (dialog.open) dismissDialog();
  // Keep the list, its scroll position and the focused post across detail navigation.
  if (view !== "field" || pageFromUrl() !== "field") {
    render();
    window.scrollTo(0, 0);
  } else {
    document.title = pages.field.title + " · Amarre";
  }
  showLinkedPost();
}

window.addEventListener("hashchange", followLocation);
window.addEventListener("storage", (e) => {
  if (e.storageArea !== localStorage) return;
  if (e.key?.startsWith(reviewPrefix)) {
    fieldProgress.delete(e.key.slice(reviewPrefix.length));
    if (view === "desk" || view === "review") render();
    return;
  }
  if (e.key === null) fieldProgress.clear();
  else if (e.key !== notesKey) return;
  try {
    notes = parseLibrary(e.newValue);
    render();
    showLinkedPost();
  } catch {}
});
document.addEventListener("click", async (e) => {
  if (!(e.target instanceof Element)) return;
  const post = e.target.closest<HTMLAnchorElement>("a[data-field-post]");
  if (post) {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (post.hash !== location.hash) {
      // A direct link has no guide history to return to when the dialog closes.
      const depth = fieldPostId() ? history.state?.fieldPostDepth : 0;
      history.pushState(
        { fieldPostDepth: typeof depth === "number" ? depth + 1 : null },
        "",
        post.href,
      );
    }
    followLocation();
    return;
  }
  const el = e.target.closest<HTMLElement>(
    "[data-action],[data-note],[data-edit],[data-area],[data-topic],[data-grade]",
  );
  if (!el) return;
  if (el.dataset.note) return noteDetail(el.dataset.note);
  if (el.hasAttribute("data-edit")) return noteForm(notes.find((n) => n.id === el.dataset.edit));
  if (el.hasAttribute("data-area") || el.hasAttribute("data-topic")) {
    const broad = el.hasAttribute("data-area")
      ? el.dataset.area
      : broadTagName(el.dataset.topic || "");
    if (broad !== undefined || dialog.open) selectedArea = broad || "";
    selectedTopic = broad === undefined ? el.dataset.topic || "" : "";
    if (dialog.open) dismissDialog();
    if (view === "map") {
      render();
      document
        .querySelector<HTMLElement>(".broad-toolbar button, .map-tag-index button")
        ?.focus({ preventScroll: true });
    } else location.hash = "map";
    return;
  }
  if (el.hasAttribute("data-grade") && session?.revealed) {
    const id = session.ids[session.index];
    const n = reviewNotes().find((n) => n.id === id);
    if (!n) {
      render();
      return;
    }
    const ok = el.dataset.grade === "remembered";
    n.repetitions = ok ? n.repetitions + 1 : 0;
    n.due =
      Date.now() + (ok ? [1, 3, 7, 14, 30][Math.min(n.repetitions - 1, 4)] * 86400000 : 600000);
    if (ok) session.remembered++;
    session.index++;
    session.revealed = false;
    if (n.field) {
      const progress = { due: n.due, repetitions: n.repetitions };
      fieldProgress.set(id, progress);
      try {
        localStorage.setItem(reviewPrefix + id, JSON.stringify(progress));
      } catch {
        notify("Review progress will last for this tab only.");
      }
    } else persist();
    render();
    return;
  }
  switch (el.dataset.action) {
    case "remove": {
      const n = notes.find((n) => n.id === editing);
      if (!n) return;
      openModal(
        '<span class="modal-icon">' +
          icon("file") +
          '</span><h2 id="modal-title">Remove this save?</h2><p class="intro">“' +
          esc(n.title) +
          '” and its review progress will be removed from this library.</p><div class="modal-actions"><button class="primary" data-action="remove-confirm">Remove save</button><button class="quiet" data-edit="' +
          esc(n.id) +
          '">Keep note</button></div>',
      );
      return;
    }
    case "remove-confirm":
      notes = notes.filter((n) => n.id !== editing);
      persist();
      close();
      render();
      return;
    case "new":
      return isLocalApp ? capture() : noteForm();
    case "manual-note":
      return noteForm();
    case "close":
      return close();
    case "export":
      return exporter();
    case "import":
      return importer();
    case "review":
      return startReview();
    case "desk":
    case "library":
      location.hash = el.dataset.action;
      return;
    case "reveal":
      if (!session) return;
      session.revealed = true;
      render();
      return;
    case "clear-filters":
      q = "";
      filter = "All sources";
      render();
      return;
    case "download":
      try {
        const entries = isLocalApp ? await currentEntries(true) : [];
        if (!el.isConnected || !dialog.open) return;
        download(zipFiles(vaultFiles(exportNotes(entries))), "Amarre-vault.zip");
        notify("Your Markdown export is ready.");
      } catch (error) {
        element("#export-stats").textContent = errorMessage(error);
      }
      return;
  }
});
document.addEventListener("keydown", (e) => {
  if (!(e.target instanceof Element)) return;
  if ((e.key === "Enter" || e.key === " ") && e.target.matches('svg [role="button"]')) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
});
document.addEventListener("input", (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return;
  if (e.target.id === "search") {
    q = e.target.value;
    element("#results").innerHTML = libraryResults();
  }
  if (e.target.name === "messages") {
    importRead++;
    element<HTMLInputElement>("#import-file").value = "";
    element("#import-preview").innerHTML = "";
    element('#import-form button[type="submit"]').hidden = false;
  }
});
let importRead = 0;

document.addEventListener("change", async (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof Picker)) return;
  if (e.target.id === "source-filter") {
    filter = e.target.value;
    element("#results").innerHTML = libraryResults();
  }
  if (e.target.id === "sort") {
    sort = e.target.value;
    element("#results").innerHTML = libraryResults();
  }
  if (e.target.id === "topic-select") {
    selectedTopic = e.target.value;
    render();
    element<Picker>("#topic-select").focus({ preventScroll: true });
  }
  if (e.target.id === "include-starters") updateStats();
  if (
    e.target instanceof HTMLInputElement &&
    e.target.id === "import-file" &&
    e.target.files?.length
  ) {
    const f = e.target.files[0],
      form = element<ReaderForm>("#import-form");
    const read = ++importRead;
    const messages = element<HTMLTextAreaElement>('[name="messages"]', form);
    messages.value = "";
    element("#import-preview", form).replaceChildren();
    element('#import-form button[type="submit"]', form).hidden = false;
    element(".form-error", form).textContent = "";
    if (f.size > 5000000) {
      element(".form-error", form).textContent = "Choose a file smaller than 5 MB.";
      return;
    }
    try {
      const text = await f.text();
      if (read !== importRead || !form.isConnected) return;
      messages.value = text;
      form.requestSubmit();
    } catch {
      if (read === importRead)
        element(".form-error", form).textContent = "This file could not be read.";
    }
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!(e.target instanceof HTMLFormElement)) return;
  const form: ReaderForm = e.target;
  let data = new FormData(form);
  const err = form.querySelector(".form-error");
  if (!err) return;
  err.textContent = "";
  if (form.id === "note-form") {
    if (form.dataset.saving) return;
    form.dataset.saving = "1";
    const submit = element<HTMLButtonElement>('button[type="submit"]', form);
    submit.disabled = true;
    const submittedLink = form.querySelector<HTMLInputElement>('[name="url"]')?.value;
    const reading = form.prepareRead?.();
    const readOK = reading ? await reading : undefined;
    submit.disabled = false;
    delete form.dataset.saving;
    if (!dialog.open || !form.isConnected) return;
    if (
      reading &&
      readOK !== true &&
      !element<HTMLTextAreaElement>('[name="body"]', form).value.trim()
    )
      return;
    if (
      reading &&
      readOK === undefined &&
      submittedLink !== form.querySelector<HTMLInputElement>('[name="url"]')?.value
    )
      return;
    data = new FormData(form);
    let latest: Note[];
    try {
      latest = parseLibrary(readStoredValue(notesKey));
    } catch {
      err.textContent = "Cannot check for newer edits. Copy your draft before closing.";
      return;
    }
    const old = editingBase,
      url = String(data.get("url") || "").trim(),
      link = old?.sample ? { url: "", source: old.source } : postURL(url);
    if (!link) {
      err.textContent = "Enter an Instagram post or reel link, or an X status link.";
      return;
    }
    if (
      link.url &&
      urlKey(old?.url || "") !== urlKey(link.url) &&
      [...latest, ...fieldRecords()].some(
        (n) => n.id !== editing && urlKey(n.url) === urlKey(link.url),
      )
    ) {
      err.textContent = "This post is already in your library.";
      return;
    }
    const body = String(data.get("body")),
      given = topicsFrom(String(data.get("topics")));
    const topics =
      old || given.length
        ? given
        : suggestedTopics(
            body,
            topicGraph(notes).topics.map((t) => t.name),
          );
    const fresh = makeNote(
      link,
      String(data.get("title")),
      body,
      topics,
      String(data.get("question") || ""),
    );
    fresh.author =
      form.importedAuthor ?? (old && urlKey(old.url) === urlKey(link.url) ? old.author : "");
    if (old) {
      // Preserve untouched text and list items exactly as stored even when
      // the browser normalizes line breaks or the editor trims whitespace.
      for (const key of ["title", "body", "topics", "question", "url"] as const) {
        if (data.get(key) === displayedFields?.get(key)) Object.assign(fresh, { [key]: old[key] });
      }
      const index = latest.findIndex((n) => n.id === old.id);
      try {
        latest[index] = mergeBrowserNote(old, latest[index], fresh);
      } catch (error) {
        err.textContent = errorMessage(error);
        return;
      }
    } else latest.unshift(fresh);
    if (!persist(latest)) return;
    close();
    render();
    notify(old ? "Note updated." : "Post saved to your library.");
  }
  if (form.id === "import-form" && !form.dataset.importing) {
    element("#import-preview", form).replaceChildren();
    const preview = element<HTMLButtonElement>('button[type="submit"]', form);
    try {
      const file = element<HTMLInputElement>("#import-file", form).files?.[0];
      const links = importMessages(String(data.get("messages")), /\.json$/i.test(file?.name ?? ""));
      previewSlackImport(form, links);
      preview.hidden = true;
    } catch (ex) {
      err.textContent = errorMessage(ex);
      preview.hidden = false;
    }
  }
});
watchPairing();
setupField({
  open: openModal,
  close,
  notify,
  browserNotes: () => notes,
  changed: () => {
    if (view === "field" && !updateFieldList()) render();
    showLinkedPost();
    if (view === "library") element("#results").innerHTML = libraryResults();
    if (view === "map" || view === "desk" || view === "review") render();
  },
});
render();
showLinkedPost();
