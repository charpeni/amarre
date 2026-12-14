import { takeInitialState } from "./initial-state.js";
import { Picker, picker } from "./picker.js";
import "./assets/garden-search.js";
import { leavePairedApp } from "./session.js";
import { savedTime, searchSaves, type SearchHit, type Searchable } from "./search.js";
import { esc, noteTags } from "./graph.js";
import { icon } from "./icons.js";
import { download } from "./vault.js";
import { originalTweet } from "./tweet.js";

import { element, errorMessage } from "./dom.js";
import type { Note, PostLink } from "./knowledge.js";

import type { FieldValues } from "@amarre/contracts";
import { controlText, editableFields, submittedFields, type FieldText } from "./editor.js";

interface FieldEntry extends PostLink, Partial<FieldValues> {
  brief?: boolean;
  batch?: string;
  id: string;
  created: number;
  state: string;
  author?: string;
  method?: string;
  warnings?: string[];
  evidence?: Note["evidence"];
  error?: string;
  supplied?: string;
  sourceRevision: string;
  sourceCleared?: boolean;
  revision?: string;
}

interface FieldActions {
  open(content: string, layout?: "note"): void;
  close(): void;
  changed(): void;
  browserNotes(): Note[];
  notify(message: string, undo?: () => void): void;
}

export const isLocalApp = ["http:", "https:"].includes(location.protocol);

let records: FieldEntry[] = [],
  lookup = "",
  filter = "",
  failure = "",
  refreshTask: Promise<void> | undefined;
let ui: FieldActions,
  loaded = false,
  refreshedDay = "",
  version = "";

export const fieldRecords = () => records;

const ready = () => records.filter((e) => e.state === "Ready");

export function fieldNotes(includeProcessing = false, entries = records): Note[] {
  return (includeProcessing ? entries : entries.filter((entry) => entry.state === "Ready")).map(
    (e) => ({
      ...e,
      title: e.title || e.source + " capture",
      summary: e.summary || "",
      question: e.question || "",
      topics: e.topics || [],
      body: e.summary || "",
      sample: false,
      field: true,
      repetitions: 0,
      due: 0,
      practice: (e.takeaways || []).join("\n"),
      cover: null,
    }),
  );
}

async function apiResponse(path: string, data?: object) {
  const r = await fetch(path, {
    method: data ? "POST" : "GET",
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data instanceof File ? data : data ? JSON.stringify(data) : undefined,
    cache: "no-store",
  });
  if (r.status === 401) {
    location.reload();
    throw Error("Pair this device first.");
  }
  if (!r.headers.get("content-type")?.includes("application/json"))
    throw Error("The local collection server is unavailable.");
  if (!r.ok) throw Error((await r.json()).error || "Could not reach your collection.");
  return r;
}

async function api<T = unknown>(path: string, data?: object): Promise<T> {
  return (await apiResponse(path, data)).json();
}

export async function currentEntries(full = false) {
  const data = await api<{ entries: FieldEntry[] }>(full ? "/api/field" : "/api/field?brief=1");
  return data.entries;
}

export async function refresh(afterWrite = false): Promise<void> {
  if (!isLocalApp) return;
  if (refreshTask) {
    if (!afterWrite) return refreshTask;
    await refreshTask;
    return refresh();
  }
  refreshTask = (async () => {
    try {
      const data = await api<{
        entries?: FieldEntry[];
        updated?: FieldEntry[];
        removed?: string[];
        version?: string;
      }>(
        version
          ? "/api/field?brief=1&delta=1&since=" + encodeURIComponent(version)
          : "/api/field?brief=1",
      );
      const day = new Date().toDateString();
      const changed =
        !loaded || refreshedDay !== day || !!data.entries || !!data.updated || !!failure;
      if (data.entries) records = data.entries;
      else if (data.updated) {
        const byId = new Map(records.map((entry) => [entry.id, entry]));
        for (const id of data.removed || []) byId.delete(id);
        for (const entry of data.updated) byId.set(entry.id, entry);
        records = [...byId.values()].sort((a, b) => b.created - a.created);
      }
      version = data.version || "";
      failure = "";
      loaded = true;
      refreshedDay = day;
      if (changed) {
        ui.changed();
        updateOpenEntry();
      }
    } catch (e) {
      if (failure !== errorMessage(e)) {
        failure = errorMessage(e);
        ui.changed();
      }
    }
  })();
  try {
    await refreshTask;
  } finally {
    refreshTask = undefined;
  }
}

let evidenceKey = "";
let evidenceTimer: number | undefined;
let evidenceResults: SearchHit[] = [];
let searchStatus = "";

// A new query or collection version invalidates older replies, including any
// in flight when the reader switches between the Library and Field Guide.
export function searchResults<T extends Searchable>(entries: T[], query: string) {
  const key = query.trim() && isLocalApp ? version + ":" + query.trim() : "";
  if (key !== evidenceKey) {
    clearTimeout(evidenceTimer);
    evidenceKey = key;
    evidenceResults = [];
    searchStatus = "";
    if (key) {
      searchStatus = "Searching source text…";
      evidenceTimer = window.setTimeout(async () => {
        try {
          const hits = await api<SearchHit[]>("/api/search", { query: query.trim() });
          if (key !== evidenceKey) return;
          evidenceResults = hits;
          searchStatus = "";
        } catch (error) {
          if (key !== evidenceKey) return;
          searchStatus = "Could not search source text. " + errorMessage(error);
        }
        ui.changed();
      }, 180);
    }
  }
  return {
    list: searchSaves(entries, query, evidenceResults),
    status: searchStatus
      ? '<p class="search-status" role="status">' + esc(searchStatus) + "</p>"
      : "",
  };
}

function postLink(id: string, className: string) {
  return (
    '<a class="' +
    className +
    '" data-field-post="' +
    esc(id) +
    '" href="#field/' +
    esc(encodeURIComponent(id)) +
    '">'
  );
}

// Browser-authored notes stay on this device. Only the list combines the two sources.
function guideEntries() {
  const local = ui.browserNotes().filter((note) => !note.sample);
  return [...records, ...local.map((note) => ({ ...note, state: "Ready" }))].sort(
    (a, b) => b.created - a.created,
  );
}

const hasEntries = () => records.length > 0 || ui.browserNotes().some((note) => !note.sample);

export function collectionStatus() {
  if (!isLocalApp) return "";
  if (failure) return '<p role="alert">' + esc(failure) + "</p>";
  return loaded ? "" : '<p role="status">Opening collection…</p>';
}

function savedList() {
  const entries = guideEntries().filter((entry) => !filter || entry.topics?.includes(filter));
  const { list, status } = searchResults(entries, lookup);
  let lastDate = "",
    items = "";
  for (const { entry, match } of list) {
    const { day, time } = savedTime(entry.created);
    if (!lookup.trim() && day !== lastDate) {
      if (items) items += "</section>";
      items += '<section class="garden-group"><h2 class="garden-date">' + esc(day) + "</h2>";
      lastDate = day;
    }
    const meta = [entry.source, entry.author && "@" + entry.author.replace(/^@/, ""), time].filter(
      Boolean,
    );
    if (entry.state !== "Ready") meta.push(entry.state);
    items +=
      postLink(entry.id, "garden-row") +
      '<span class="garden-title">' +
      esc(entry.title || entry.source + " capture") +
      '</span><span class="garden-meta">' +
      esc(meta.join(" · ")) +
      "</span>" +
      match +
      "</a>";
  }
  if (items) return status + items + (lastDate ? "</section>" : "");
  if (status) return status;
  if (lookup || filter) return '<p class="garden-message">No matching saves</p>';
  if (!loaded) return failure ? "" : '<p class="garden-meta">Opening your collection…</p>';
  return '<p class="garden-message">Your saved posts will appear here.</p><button class="garden-link" data-field="capture">Save your first post</button>';
}

function fieldContents() {
  const error = failure
    ? '<p class="garden-message" role="alert">' +
      esc(failure) +
      ' <button class="garden-link" data-field="pair">Pair again</button></p>'
    : "";
  const activeFilter = filter
    ? '<p class="garden-meta">Topic: ' +
      esc(filter) +
      ' · <button class="garden-link" data-field="clear-topic">Show all</button></p>'
    : "";
  return error + activeFilter + savedList();
}

export function updateFieldList() {
  const list = document.querySelector<HTMLElement>("#garden-saves");
  if (!list) return false;
  const active = document.activeElement?.closest<HTMLElement>("[data-field-post]");
  list.innerHTML = fieldContents();
  if (active)
    Array.from(list.querySelectorAll<HTMLElement>("[data-field-post]"))
      .find((link) => link.dataset.fieldPost === active.dataset.fieldPost)
      ?.focus({ preventScroll: true });
  const search = document.querySelector<HTMLElement>("garden-search");
  if (search) search.hidden = !hasEntries();
  return true;
}

export function fieldView() {
  return (
    '<div class="garden"><header class="garden-head"><h1 class="amarre-wordmark">Amarre</h1><button class="garden-more" data-field="menu" aria-label="Field guide menu" aria-haspopup="dialog"><svg width="24" height="16" viewBox="0 0 24 16" fill="currentColor" aria-hidden="true"><circle cx="4" cy="8" r="1.6"/><circle cx="12" cy="8" r="1.6"/><circle cx="20" cy="8" r="1.6"/></svg></button></header>' +
    '<div class="garden-scroll" id="garden-saves">' +
    fieldContents() +
    "</div>" +
    '<div class="garden-foot"><garden-search query="' +
    esc(lookup) +
    '" ' +
    (!hasEntries() ? "hidden" : "") +
    "></garden-search></div></div>"
  );
}

function fieldMenu() {
  const topics = [...new Set(guideEntries().flatMap((e) => e.topics || []))].sort();
  const filters = topics.length
    ? '<label for="field-topic-trigger">Filter by topic</label>' +
      picker(
        "field-topic",
        "Filter by topic",
        [{ value: "", label: "All topics" }, ...topics.map((value) => ({ value, label: value }))],
        filter,
      )
    : "";
  ui.open(
    '<h2 id="modal-title">Field guide</h2><nav class="garden-menu" aria-label="Field guide tools"><button data-field="capture">Save a post</button><a href="#map">Knowledge map</a><a href="#desk">Learning desk</a><a href="#library">Library</a><button data-field="summary-settings">Summary settings</button><button data-field="phone">Share from your phone</button><button data-field="obsidian">Sync with Obsidian</button><button data-field="transfer">Export or import collection</button><button data-field="trash">Trash and Slack imports</button><button data-field="devices">Paired devices</button><a href="/about/">About Amarre</a><a href="/about/privacy/">Privacy</a><a href="https://github.com/charpeni/amarre" rel="noreferrer">Source on GitHub</a><a href="/integrations/amarre-source.tar.gz" download>Source for this build</a><button data-field="unpair">Unpair this browser</button></nav>' +
      filters,
  );
}

interface TrashItem {
  id: string;
  removed: number;
  title?: string;
  url: string;
  state: string;
}

async function changeTrash(item: Pick<TrashItem, "id" | "removed">, action: "restore" | "delete") {
  await api("/api/trash/change", { id: item.id, removed: item.removed, action });
  await refresh(true);
}

async function moveEntry(id: string) {
  const entry = records.find((e) => e.id === id);
  if (
    !entry ||
    !confirm(
      "Move this post to Trash on all paired devices? Existing Obsidian files stay in your vault.",
    )
  )
    return;
  try {
    const { undo } = await api<{ undo: Pick<TrashItem, "id" | "removed"> }>("/api/trash", {
      id,
      state: entry.state,
      revision: entry.revision,
      sourceRevision: entry.sourceRevision,
    });
    ui.close();
    await refresh(true);
    ui.notify("Moved to Trash.", async () => {
      try {
        await changeTrash(undo, "restore");
        ui.notify("Post restored.");
      } catch (error) {
        ui.notify(errorMessage(error));
      }
    });
  } catch (error) {
    alert(errorMessage(error));
  }
}

async function trashMenu(message = "") {
  ui.open(`<h2 id="modal-title">Trash and Slack imports</h2>
    <p>Trashed posts stay on this server until you delete them permanently. Obsidian files are left alone. Restoring a queued post resumes processing.</p>
    <p role="status" class="hint">Loading…</p><div id="trash-items"></div>`);
  const list = element("#trash-items");
  const status = element('[role="status"]', list.parentElement!);
  try {
    const items = await api<TrashItem[]>("/api/trash");
    if (!list.isConnected) return;
    const batches = new Map<string, FieldEntry[]>();
    for (const entry of records) {
      if (!entry.batch) continue;
      const group = batches.get(entry.batch) ?? [];
      group.push(entry);
      batches.set(entry.batch, group);
    }
    status.textContent = message;
    list.innerHTML =
      "<h3>Trash</h3>" +
      (items.length
        ? items
            .map(
              (item, index) =>
                `<div class="trash-row"><span>${item.title ? "<strong>" + esc(item.title) + "</strong><br>" : ""}${esc(item.url)}<br>
      <small>Removed ${esc(new Date(item.removed).toLocaleString())}${item.state === "Queued" ? " · Resumes on restore" : ""}</small></span>
      <button class="secondary" data-restore="${index}">Restore</button>
      <button class="quiet trash-action" data-delete="${index}">Delete permanently</button></div>`,
            )
            .join("")
        : "<p>Trash is empty.</p>") +
      (batches.size
        ? "<h3>Slack imports</h3><p>Move posts added by one import to Trash. Existing posts and jobs already running stay in your collection.</p>" +
          [...batches]
            .map(
              ([batch, group]) => `<div class="trash-row">
        <details><summary>${esc(new Date(group[0].created).toLocaleString())} · ${group.length} ${group.length === 1 ? "post" : "posts"}</summary><ul>${group.map((e) => "<li>" + esc(e.title || e.url) + "</li>").join("")}</ul></details>
        <button class="quiet trash-action" data-batch="${esc(batch)}">Move import to Trash</button></div>`,
            )
            .join("")
        : "");
    list.onclick = async (event) => {
      const button = event.target instanceof Element ? event.target.closest("button") : null;
      if (!button || button.disabled) return;
      button.disabled = true;
      try {
        const { batch, restore, delete: permanent } = button.dataset;
        if (batch) {
          if (
            !confirm(
              "Move the posts from this import to Trash on all devices? Your Obsidian files will stay in place.",
            )
          )
            return;
          const result = await api<{ count: number; processing: number }>("/api/trash", { batch });
          await refresh(true);
          if (list.isConnected)
            await trashMenu(
              "Moved " +
                result.count +
                " to Trash. " +
                (result.processing ? result.processing + " still processing." : ""),
            );
        } else {
          const item = items[Number(restore ?? permanent)];
          if (
            permanent &&
            !confirm(
              "Permanently delete “" +
                (item.title || item.url) +
                "” and its evidence from Amarre? This cannot be undone." +
                (item.title ? "\n\n" + item.url : ""),
            )
          )
            return;
          await changeTrash(item, permanent ? "delete" : "restore");
          if (list.isConnected) await trashMenu(permanent ? "Post deleted." : "Post restored.");
        }
      } catch (error) {
        status.textContent = errorMessage(error);
      } finally {
        button.disabled = false;
      }
    };
  } catch (error) {
    status.textContent = errorMessage(error);
  }
}

function collectionTransfer() {
  ui.open(
    '<h2 id="modal-title">Export or import collection</h2>' +
      '<p class="intro">Move your shared field guide between Amarre installations. The JSON file includes saved posts, edits, topics and source evidence. Browser-only notes and account settings stay on this device or host.</p>' +
      '<div class="modal-actions"><button type="button" class="secondary" id="export-collection">Export collection</button></div>' +
      '<form id="collection-import"><label>Amarre collection file<input type="file" name="archive" accept=".json,application/json" required></label>' +
      '<p class="hint">Import adds missing posts and keeps your current copy of any post you already have.</p>' +
      '<div class="modal-actions"><button class="primary">Import collection</button></div></form>' +
      '<p id="transfer-status" role="status"></p>',
  );
  const status = element("#transfer-status");
  const exportButton = element<HTMLButtonElement>("#export-collection");
  exportButton.onclick = async () => {
    exportButton.disabled = true;
    status.textContent = "Preparing export…";
    try {
      const response = await apiResponse("/api/collection/export");
      download(await response.blob(), "amarre-collection.json");
      status.textContent = "Your collection is ready to download.";
    } catch (error) {
      status.textContent = errorMessage(error);
    } finally {
      exportButton.disabled = false;
    }
  };
  const form = element<HTMLFormElement>("#collection-import");
  form.onsubmit = async (event) => {
    event.preventDefault();
    const file = element<HTMLInputElement>('[name="archive"]', form).files?.[0];
    if (!file) return;
    const submit = element<HTMLButtonElement>("button", form);
    submit.disabled = true;
    status.textContent = "Importing collection…";
    try {
      const { imported, skipped, paused } = await api<{
        imported: number;
        skipped: number;
        paused?: number;
      }>("/api/collection/import", file);
      form.reset();
      status.textContent =
        "Imported " +
        imported +
        ". Already in your collection: " +
        skipped +
        "." +
        (paused ? " " + paused + " unfinished. Reprocess these entries to continue." : "");
      await refresh(true);
    } catch (error) {
      status.textContent = errorMessage(error);
    } finally {
      submit.disabled = false;
    }
  };
}

async function devices() {
  const { devices } = await api<{
    devices: { id: string; label: string; created: number; current: boolean }[];
  }>("/api/devices");
  const items = devices.map((device) => {
    const detail = device.created
      ? new Date(device.created * 1000).toLocaleString()
      : "Paired before this update";
    return (
      "<li>" +
      esc(device.label) +
      " · " +
      esc(detail) +
      (device.current
        ? " · This browser"
        : ' <button class="secondary" data-field="revoke" data-id="' +
          esc(device.id) +
          '">Revoke</button>') +
      "</li>"
    );
  });
  ui.open(
    '<h2 id="modal-title">Paired devices</h2><p>Browsers, Obsidian vaults and other integrations with access to this server.</p>' +
      (items.length ? "<ul>" + items.join("") + "</ul>" : "<p>No paired devices.</p>") +
      '<div class="garden-menu"><button data-field="rotate-inbox">Replace inbox address</button>' +
      '<button data-field="rotate-pair">Replace pairing code</button></div>',
  );
}

function needsPrivateAddress() {
  const host = location.hostname.toLowerCase().replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    host === "[::]" ||
    /^127\.\d+\.\d+\.\d+$/.test(host)
  );
}

const networkGuide =
  '<a class="text-link" href="/about/docs/desktop/#connect-another-device">Connect another device</a>';

async function phone() {
  ui.open(`
    <span class="modal-icon">${icon("link", 21)}</span>
    <h2 id="modal-title">Share from your phone</h2>
    <p class="intro">Copy a link from Instagram or X, then paste it into Amarre while connected to your LAN or private VPN.</p>
    <button class="secondary" data-field="capture">Save a post</button>
    <details class="source-evidence"><summary>Android share menu</summary>
      <ol class="shortcut-steps">
        <li>In <a class="text-link" href="https://http-shortcuts.rmy.ch/" target="_blank" rel="noreferrer">HTTP Shortcuts</a>, create a global variable named <code>post</code>. Enable <strong>Allow Receiving Value from Share Dialog</strong> and <strong>JSON encode</strong>.</li>
        <li>Create an HTTP shortcut named <strong>Save to Amarre</strong>. Choose <strong>POST</strong> and paste the private inbox address below as its URL.</li>
        <li>Under <strong>Request Body / Parameters</strong>, choose <strong>Custom Text</strong> and set <strong>Content-Type</strong> to <code>application/json</code>. Enter <code>{"url":""}</code> and insert the <code>post</code> variable between the empty quotes using the <strong>{}</strong> button.</li>
        <li>From a post, tap <strong>Share → HTTP Shortcuts</strong>. Choose <strong>Save to Amarre</strong> if prompted.</li>
      </ol>
    </details>
    <details class="source-evidence"><summary>iPhone share sheet</summary>
      <ol class="shortcut-steps">
        <li>In Apple Shortcuts, create <strong>Save to Amarre</strong>. In Details, turn on <strong>Show in Share Sheet</strong> and accept <strong>URLs</strong> and <strong>Text</strong>.</li>
        <li>Add <strong>Get Contents of URL</strong> and paste the private inbox address below. Set <strong>Method</strong> to <strong>POST</strong> and <strong>Request Body</strong> to <strong>JSON</strong>.</li>
        <li>Add a <strong>Text</strong> field named <code>url</code>. Choose <strong>Shortcut Input</strong> as its value.</li>
        <li>From a post, open the share sheet and choose <strong>Save to Amarre</strong>. Allow local network access if iOS asks.</li>
      </ol>
    </details>
    <div id="phone-address" aria-live="polite"><p class="hint">Loading your private inbox address…</p></div>
  `);
  const address = element("#phone-address");
  if (needsPrivateAddress()) {
    address.innerHTML =
      "<p>This address works on this computer only. To get an inbox address your phone can use, enable private LAN or VPN access, then reopen Amarre at that address.</p>" +
      networkGuide;
    return;
  }
  try {
    const { path } = await api<{ path: string }>("/api/phone");
    if (!address.isConnected) return;
    address.innerHTML = `<label class="shortcut-label">Private inbox address<input id="inbox-url" readonly></label>
      <button class="secondary" type="button" data-field="copy">${icon("link", 15)} Copy inbox address</button>
      <p class="hint">Anyone with this address and access to your network can submit posts.</p>`;
    element<HTMLInputElement>("#inbox-url").value = location.origin + path;
  } catch (e) {
    address.textContent = errorMessage(e);
  }
}

export function savePost(url: string, batch?: string) {
  return api<{ message: string; id: string; state: string }>("/api/collect", { url, batch });
}

export function capture() {
  ui.open(
    '<span class="modal-icon">' +
      icon("save", 20) +
      '</span><h2 id="modal-title">Save a post</h2><p class="intro">Amarre saves the link to your collection, then reads and classifies the post.</p><form id="field-capture"><label>Instagram or X link<input type="url" required name="url" placeholder="Paste a post or Reel URL" autofocus></label><p class="form-error" role="alert"></p><div class="modal-actions"><button class="primary">Save post</button><button class="quiet" type="button" data-action="manual-note">Write a browser-only note</button></div></form>',
  );
  const form = element<HTMLFormElement>("#field-capture");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = element<HTMLButtonElement>("button", form);
    btn.disabled = true;
    try {
      const entry = await savePost(element<HTMLInputElement>('[name="url"]', form).value);
      ui.close();
      await refresh(true);
      ui.changed();
      ui.notify(entry.message);
    } catch (err) {
      element(".form-error", form).textContent = errorMessage(err);
    } finally {
      btn.disabled = false;
    }
  };
}

export function entryDetail(id: string) {
  const entry = records.find((item) => item.id === id);
  if (!entry) return;
  ui.open(
    '<div id="entry-byline" class="source-meta"></div><h2 id="modal-title" style="margin:12px 0"></h2>' +
      '<p class="entry-status" role="status">Status: <strong id="entry-state" data-id="' +
      esc(id) +
      '"></strong></p>' +
      originalTweet(entry) +
      '<div id="entry-card"></div><div id="entry-retry-panel"></div>',
    "note",
  );
  updateOpenEntry();
}

let renderedEntry: FieldEntry | undefined;

function updateOpenEntry() {
  const status = document.querySelector<HTMLElement>("dialog[open] #entry-state");
  if (!status) return;
  const entry = records.find((item) => item.id === status.dataset.id);
  if (!entry) {
    ui.close();
    ui.notify("This post is no longer in the collection.");
    return;
  }
  const first = !status.textContent;
  if (!first && entry === renderedEntry) return;
  renderedEntry = entry;
  const saved = document.querySelector("dialog[open] .tweet-saved");
  if (saved)
    saved.textContent = entry.evidence?.find((item) => item.kind === "Post text")?.text ?? "";
  const canRetry = entry.state === "Ready" || entry.state === "Needs attention";
  if (status.textContent !== entry.state) status.textContent = entry.state;
  renderEntryCard(entry);
  const panel = element("#entry-retry-panel");
  const details = panel.querySelector("details");
  const submit = panel.querySelector<HTMLButtonElement>("#field-retry button");
  if (submit) submit.disabled = !canRetry || !!entry.brief;
  if (entry.brief && canRetry) {
    void loadDetail(entry, status);
    return;
  }
  // Keep the open form and its original revisions while the reader is typing.
  const input = panel.querySelector("textarea");
  if (
    details?.open ||
    (input && input.value !== input.defaultValue) ||
    panel.querySelector("input:checked")
  )
    return;
  if (canRetry) renderRetryForm(entry, panel);
  else panel.replaceChildren();
}

async function loadDetail(entry: FieldEntry, status: HTMLElement) {
  try {
    const detail = await api<FieldEntry>("/api/field/" + encodeURIComponent(entry.id));
    if (!status.isConnected || !status.closest("dialog[open]") || renderedEntry !== entry) return;
    const index = records.indexOf(entry);
    if (index < 0) return;
    records[index] = { ...detail, batch: entry.batch };
    updateOpenEntry();
  } catch (error) {
    if (!status.isConnected || renderedEntry !== entry) return;
    const form = document.querySelector("#field-retry");
    if (form) {
      element(".form-error", form).textContent =
        errorMessage(error) + " Copy your draft before reopening this entry.";
      return;
    }
    element("#entry-retry-panel").innerHTML =
      '<p role="alert">' +
      esc(errorMessage(error)) +
      '</p><button class="secondary" data-field="reload-entry" data-id="' +
      esc(entry.id) +
      '">Reload entry</button>';
  }
}

function renderEntryCard(e: FieldEntry) {
  const { id } = e;
  const links = ready()
    .filter((x) => x.id !== id)
    .map((x) => ({
      item: x,
      shared: (x.topics || []).filter(
        (t) =>
          !["Other", "Unclassified"].includes(t) &&
          (e.topics || []).some((y) => y.toLowerCase() === t.toLowerCase()),
      ),
    }))
    .filter((x) => x.shared.length)
    .sort((a, b) => b.shared.length - a.shared.length)
    .slice(0, 4);
  const related = links.length
    ? "<h3>Connected entries</h3>" +
      links
        .map(
          ({ item, shared }) =>
            postLink(item.id, "connection entry-connection") +
            "<span><strong>" +
            esc(item.title) +
            "</strong><small>" +
            esc(shared.join(" · ")) +
            '</small></span><span class="connection-line" aria-hidden="true"></span></a>',
        )
        .join("")
    : "";
  element("#entry-byline").innerHTML =
    icon(e.source === "X" ? "x" : "instagram", 16) +
    esc(e.source) +
    (e.author ? " · @" + esc(e.author.replace(/^@/, "")) : "");
  element("#modal-title").textContent = e.title || e.source + " capture";
  const card = element("#entry-card");
  const description =
    e.summary ||
    (e.state === "Ready" || e.state === "Needs attention"
      ? ""
      : "Processing continues after you close this entry.");
  const expanded = [...card.querySelectorAll<HTMLDetailsElement>("details[open]")].map(
    (section) => section.dataset.evidence,
  );
  card.innerHTML =
    (e.topics?.length || e.state === "Ready" ? noteTags(e.topics ?? []) : "") +
    '<div class="detail-body">' +
    (e.method ? '<p class="hint">' + esc(e.method) + "</p>" : "") +
    (description ? "<p>" + esc(description) + "</p>" : "") +
    (e.takeaways?.length
      ? "<h3>Takeaways</h3><ul>" +
        e.takeaways.map((t) => "<li>" + esc(t) + "</li>").join("") +
        "</ul>"
      : "") +
    (e.question ? "<h3>Recall</h3><p>" + esc(e.question) + "</p>" : "") +
    (e.evidence || [])
      .map(
        (ev) =>
          '<details class="source-evidence" data-evidence="' +
          esc(JSON.stringify([ev.kind, ev.attachmentId])) +
          '"><summary>' +
          esc(ev.kind) +
          '</summary><p class="preline">' +
          esc(ev.text) +
          "</p></details>",
      )
      .join("") +
    (e.error && !e.warnings?.includes(e.error)
      ? '<p class="hint" role="status">' + esc(e.error) + "</p>"
      : "") +
    (e.warnings || []).map((w) => '<p class="hint">' + esc(w) + "</p>").join("") +
    related +
    '</div><div class="modal-actions entry-actions">' +
    (e.source === "X"
      ? ""
      : '<a class="secondary" href="' +
        esc(e.url) +
        '" rel="noopener noreferrer" target="_blank">Original post ' +
        icon("open", 15) +
        "</a>") +
    (!e.brief && e.state === "Ready"
      ? '<button class="quiet" data-field="edit" data-id="' +
        esc(id) +
        '">' +
        icon("edit", 15) +
        "Edit entry</button>"
      : "") +
    (["Ready", "Queued", "Needs attention"].includes(e.state)
      ? '<button class="quiet trash-action" data-field="remove-entry" data-id="' +
        esc(id) +
        '">Move to Trash</button>'
      : "") +
    "</div>";
  for (const section of card.querySelectorAll<HTMLDetailsElement>("details[data-evidence]")) {
    if (expanded.includes(section.dataset.evidence)) section.open = true;
  }
}

function renderRetryForm(e: FieldEntry, panel: HTMLElement) {
  const { id } = e;
  panel.innerHTML =
    '<details class="source-evidence"><summary>Retry or add source text</summary><form id="field-retry"><label>Additional source text<textarea name="text" maxlength="30000" rows="3">' +
    "</textarea></label>" +
    (e.state === "Ready" && e.revision
      ? '<label class="read-option"><input type="checkbox" name="replace"> Regenerate all five note fields, including my edits</label>'
      : "") +
    '<p class="form-error" role="alert"></p><button class="secondary">Reprocess entry</button></form></details>';
  const form = panel.querySelector<HTMLFormElement>("#field-retry");
  if (form) {
    const input = element<HTMLTextAreaElement>('[name="text"]', form);
    input.defaultValue = e.supplied ?? "";
    const original = input.value;
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        await api("/api/retry", {
          id,
          text: input.value === original ? undefined : input.value,
          sourceRevision: e.sourceRevision,
          replaceRevision: form.querySelector<HTMLInputElement>('[name="replace"]')?.checked
            ? e.revision
            : undefined,
        });
        form.closest("details")?.remove();
        await refresh(true);
        ui.notify("Entry queued.");
      } catch (err) {
        element(".form-error", form).textContent = errorMessage(err);
      }
    };
  }
}

function obsidianSetup() {
  ui.open(
    '<h2 id="modal-title">Sync with Obsidian</h2><p class="intro">Keep your field guide in your vault. Edits to titles, summaries, topics, takeaways, and recall questions sync in both directions.</p><ol class="shortcut-steps"><li>Unzip the plugin into <code>.obsidian/plugins/</code> inside your vault.</li><li>In Obsidian, open <strong>Settings → Community plugins</strong> and enable <strong>Amarre Sync</strong>. Reload Obsidian if needed.</li><li>Open the plugin settings, enter <code>' +
      esc(location.origin) +
      "</code> and the code from <strong>pairing_code</strong> on your host.</li></ol>" +
      (needsPrivateAddress()
        ? "<p>This address works for a vault on this computer. To sync a vault on a phone or another device, use a private LAN or VPN address. " +
          networkGuide +
          ".</p>"
        : "") +
      '<p class="hint">Ready field-guide entries sync every minute while Obsidian is open. Browser-only learning desk notes are available through the Markdown export.</p><div class="modal-actions"><a class="primary" href="/integrations/amarre-sync.zip" download>Download Obsidian plugin</a><button class="quiet" data-action="export">Export Markdown</button></div>',
  );
}

function editEntry(id: string) {
  const entry = records.find((e) => e.id === id);
  if (!entry || entry.state !== "Ready") return;
  ui.open(
    // Field text is assigned below. Markup would drop a leading line break from a textarea.
    '<h2 id="modal-title">Edit entry</h2><form id="field-editor"><label>Title<input required maxlength="300" name="title"></label><label>Summary<textarea rows="5" maxlength="30000" name="summary"></textarea></label><label>Topics, one per line<textarea rows="3" name="topics"></textarea></label><label>Takeaways, one per line<textarea rows="3" name="takeaways"></textarea></label><label>Recall question<textarea name="question" maxlength="2000"></textarea></label>' +
      (entry.sourceCleared
        ? '<label class="read-option"><input type="checkbox" name="acknowledge"> I reviewed these fields after clearing the pasted source. Dismiss the warning</label>'
        : "") +
      '<p class="form-error" role="alert"></p><div class="modal-actions"><button class="primary">Save changes</button><button type="button" class="quiet" data-action="close">Cancel</button></div></form>',
    "note",
  );
  const form = element<HTMLFormElement>("#field-editor");
  const original: FieldValues = {
    title: entry.title ?? "",
    summary: entry.summary ?? "",
    topics: entry.topics ?? [],
    takeaways: entry.takeaways ?? [],
    question: entry.question ?? "",
  };
  const control = (key: keyof FieldValues) =>
    element<HTMLInputElement | HTMLTextAreaElement>('[name="' + key + '"]', form);
  const read = () =>
    Object.fromEntries(editableFields.map((key) => [key, control(key).value])) as FieldText;
  for (const key of editableFields) control(key).value = controlText(original, key);
  // What each control shows now, after the browser's own normalization.
  const displayed = read();
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const fields = submittedFields(original, displayed, read());
    try {
      const acknowledge = form.querySelector<HTMLInputElement>('[name="acknowledge"]')?.checked;
      await api("/api/obsidian", {
        id,
        revision: entry.revision,
        fields,
        // The server rejects the acknowledgement if the card or pasted source changed since.
        ...(acknowledge
          ? { acknowledgeClearedSource: true, sourceRevision: entry.sourceRevision }
          : {}),
      });
      await refresh(true);
      if (form.isConnected && form.closest("dialog")?.open) entryDetail(id);
      ui.notify("Entry updated.");
    } catch (error) {
      element(".form-error", form).textContent = errorMessage(error);
    }
  };
}

export function setupField(actions: FieldActions) {
  ui = actions;
  if (!isLocalApp) return;
  document.addEventListener("click", async (e) => {
    if (!(e.target instanceof Element)) return;
    const btn = e.target.closest<HTMLElement>("[data-field]");
    if (!btn) return;
    switch (btn.dataset.field) {
      case "menu":
        return fieldMenu();
      case "clear-topic":
        filter = "";
        updateFieldList();
        return;
      case "pair":
        return location.reload();
      case "unpair":
        try {
          await api("/api/unpair", {});
          leavePairedApp();
        } catch (error) {
          ui.notify(errorMessage(error));
        }
        return;
      case "reload-entry":
        return entryDetail(btn.dataset.id!);
      case "remove-entry":
        return moveEntry(btn.dataset.id!);
      case "trash":
        return trashMenu();
      case "transfer":
        return collectionTransfer();
      case "devices":
      case "revoke":
      case "rotate-pair":
      case "rotate-inbox":
        try {
          if (btn.dataset.field === "revoke") {
            if (
              !confirm(
                "Revoke access for this device? Devices using this credential must pair again.",
              )
            )
              return;
            await api("/api/devices/revoke", { id: btn.dataset.id });
          } else if (btn.dataset.field.startsWith("rotate-")) {
            const inbox = btn.dataset.field === "rotate-inbox";
            if (
              !confirm(
                inbox
                  ? "Replace the inbox address? Update each phone shortcut with the new address."
                  : "Replace the pairing code on the host? Paired devices keep their access.",
              )
            )
              return;
            await api("/api/devices/rotate", { secret: inbox ? "inbox" : "pair" });
            if (inbox) return phone();
            ui.notify("The new code is in pairing_code on the host.");
          }
          await devices();
        } catch (error) {
          ui.notify(errorMessage(error));
        }
        return;
      case "summary-settings":
        return location.assign("/settings");
      case "phone":
        return phone();
      case "obsidian":
        return obsidianSetup();
      case "edit":
        if (btn.dataset.id) editEntry(btn.dataset.id);
        return;
      case "capture":
        return capture();
      case "copy": {
        const el = element<HTMLInputElement>("#inbox-url");
        el.focus();
        el.select();
        el.setSelectionRange(0, el.value.length);
        try {
          if (navigator.clipboard) await navigator.clipboard.writeText(el.value);
          else if (!document.execCommand("copy")) throw Error();
          btn.textContent = "Copied";
        } catch {
          btn.textContent = "Address selected — choose Copy";
        }
        return;
      }
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target instanceof HTMLInputElement && e.target.id === "field-search") {
      lookup = e.target.value;
      updateFieldList();
      window.scrollTo(0, 0);
    }
  });
  document.addEventListener("change", (e) => {
    if (e.target instanceof Picker && e.target.id === "field-topic") {
      filter = e.target.value;
      ui.close();
      updateFieldList();
      window.scrollTo(0, 0);
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  const initial = takeInitialState<{ entries: FieldEntry[]; version: string }>();
  if (initial) {
    records = initial.entries;
    version = initial.version;
    loaded = true;
    refreshedDay = new Date().toDateString();
  } else {
    void refresh();
  }
  setInterval(() => {
    if (!document.hidden) refresh();
  }, 4500);
}
