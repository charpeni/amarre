import { postURL, urlKey, type Note } from "./knowledge.js";

export const readerAvailable = location.protocol === "http:" || location.protocol === "https:";

interface ReadResult {
  url: string;
  body: string;
  author?: string;
  hasDescriptions?: boolean;
}

export interface ReaderForm extends HTMLFormElement {
  cancelReader?: () => void;
  prepareRead?: () => Promise<boolean | undefined> | undefined;
  importedAuthor?: string;
}

export async function readPost(url: string, signal: AbortSignal): Promise<ReadResult> {
  const response = await fetch("/api/read-post", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ url }),
    signal,
  });
  if (!response.headers.get("content-type")?.includes("application/json")) {
    throw Error("The local reader is unavailable. Open your self-hosted Amarre app to read links.");
  }
  const data: unknown = await response.json();
  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : "Could not read this post.";
    throw Object.assign(Error(message), { status: response.status });
  }
  if (
    !data ||
    typeof data !== "object" ||
    !("url" in data) ||
    typeof data.url !== "string" ||
    !postURL(data.url) ||
    !("body" in data) ||
    typeof data.body !== "string" ||
    !data.body.trim()
  ) {
    throw Error("The platform returned no readable post text.");
  }
  return {
    url: data.url,
    body: data.body,
    author: "author" in data && typeof data.author === "string" ? data.author : undefined,
    hasDescriptions: "hasDescriptions" in data && data.hasDescriptions === true,
  };
}

export function readerControls() {
  if (!readerAvailable) {
    return '<p class="reader-status">For automatic import, open your self-hosted Amarre app.</p>';
  }
  return '<div class="reader-controls"><button type="button" class="secondary" id="read-post">Read post</button><span id="reader-status" class="reader-status" role="status">Public post text and available image descriptions.</span></div>';
}

export function attachReader(form: ReaderForm, knownNote?: Note) {
  if (!readerAvailable) return;
  const url = form.elements.namedItem("url");
  const body = form.elements.namedItem("body");
  const status = form.querySelector<HTMLElement>("#reader-status");
  const button = form.querySelector<HTMLButtonElement>("#read-post");
  if (
    !(url instanceof HTMLInputElement) ||
    !(body instanceof HTMLTextAreaElement) ||
    !status ||
    !button
  )
    return;
  const initialURL = url.value;
  let timer: number | undefined;
  let controller: AbortController | undefined;
  let task: Promise<boolean | undefined> | undefined;
  let lastText: string | undefined;
  let readKey: string | undefined;
  let bodyEdited = false;
  body.addEventListener("input", () => {
    bodyEdited = true;
  });

  const cancel = () => {
    clearTimeout(timer);
    controller?.abort();
    task = undefined;
    button.disabled = false;
  };
  form.cancelReader = cancel;
  form.prepareRead = () => {
    clearTimeout(timer);
    if (task) return task;
    if (!body.value.trim() && !readKey && (!knownNote || url.value !== initialURL)) return start();
  };

  const start = (): Promise<boolean | undefined> | undefined => {
    clearTimeout(timer);
    const link = postURL(url.value.trim());
    if (!link) {
      status.textContent = "Enter an Instagram post or reel, or an X status link.";
      return;
    }
    if (task) return task;
    controller = new AbortController();
    const signal = controller.signal;
    const beforeBody = body.value;
    readKey = urlKey(link.url);
    button.disabled = true;
    status.textContent = "Reading from " + link.source + "…";
    task = (async () => {
      try {
        const post = await readPost(link.url, signal);
        if (signal.aborted || !form.isConnected) return;
        url.value = post.url;
        readKey = urlKey(post.url);
        if (
          !body.value.trim() ||
          (body.value === beforeBody && !bodyEdited && body.value === lastText)
        ) {
          body.value = post.body;
          lastText = post.body;
        } else if (body.value !== post.body) {
          // Preserve the user's writing when source text arrives during editing.
          const preview = document.createElement("details");
          preview.className = "read-preview";
          const heading = document.createElement("summary");
          heading.textContent = "View imported source text";
          const content = document.createElement("p");
          content.className = "preline";
          content.textContent = post.body;
          const use = document.createElement("button");
          use.type = "button";
          use.className = "secondary";
          use.textContent = "Use source text";
          use.onclick = () => {
            body.value = post.body;
            lastText = post.body;
            bodyEdited = false;
            preview.remove();
          };
          preview.append(heading, content, use);
          form.querySelector(".read-preview")?.remove();
          button.parentElement?.after(preview);
        }
        form.importedAuthor = post.author || "";
        const kind = post.hasDescriptions
          ? "Text and image descriptions"
          : link.source === "Instagram"
            ? "Caption"
            : "Post text";
        status.textContent =
          kind + " imported" + (post.author ? " from @" + post.author : "") + ".";
        return true;
      } catch (error) {
        if (!signal.aborted) {
          status.textContent =
            (error instanceof TypeError
              ? "Could not reach the local reader."
              : error instanceof Error
                ? error.message
                : String(error)) + " You can still save the link or enter text below.";
        }
        return false;
      } finally {
        if (!signal.aborted) {
          button.disabled = false;
          task = undefined;
        }
      }
    })();
    return task;
  };

  button.onclick = start;
  url.addEventListener("input", () => {
    cancel();
    if (body.value === lastText && !bodyEdited) body.value = "";
    if (!body.value) bodyEdited = false;
    lastText = undefined;
    readKey = undefined;
    form.importedAuthor = "";
    form.querySelector(".read-preview")?.remove();
    status.textContent = "Paste a public post link to read it.";
    if (postURL(url.value.trim())) timer = setTimeout(start, 350);
  });
}

// Two workers keep large Slack imports responsive and avoid bursts of platform requests.
export async function enrichLinks(
  notes: Note[],
  signal: AbortSignal,
  onProgress: (finished: number, total: number) => void,
) {
  const queue = notes.filter((n) => !n.body.trim());
  let next = 0,
    finished = 0,
    stopped = false;

  async function worker() {
    while (next < queue.length && !signal.aborted && !stopped) {
      const note = queue[next++];
      try {
        const post = await readPost(note.url, signal);
        if (signal.aborted) return;
        Object.assign(note, { url: post.url, body: post.body, author: post.author });
        const first = post.body.split(/(?<=[.!?])\s+|\n/)[0];
        note.title = first.slice(0, 85);
        note.summary = first.slice(0, 175);
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof Error && "status" in error && error.status === 429) stopped = true;
      }
      onProgress(++finished, queue.length);
    }
  }

  await Promise.all([worker(), worker()]);
}
