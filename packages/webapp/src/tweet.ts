import { element } from "./dom.js";
import { esc } from "./graph.js";
import { icon } from "./icons.js";
import { postURL, type PostLink } from "./knowledge.js";

const embedOrigin = "https://platform.twitter.com";

export function originalTweet(post: PostLink) {
  if (post.source !== "X") return "";
  const link = postURL(post.url);
  if (link?.source !== "X") return "";
  const id = link.url.split("/").at(-1)!;
  return `<amarre-tweet data-id="${id}"><details open><summary>Original post from X</summary>
    <div class="tweet-content"><p class="hint" role="status"></p><blockquote class="tweet-saved" aria-label="Saved post text"></blockquote>
    <a class="text-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">Open on X ${icon("open", 14)}</a></div></details></amarre-tweet>`;
}

class OriginalTweet extends HTMLElement {
  private stop?: () => void;

  connectedCallback() {
    const details = element<HTMLDetailsElement>("details", this);
    details.ontoggle = () => {
      this.stop?.();
      if (details.open && this.isConnected) this.load();
    };
  }

  disconnectedCallback() {
    this.stop?.();
  }

  private load() {
    const content = element(".tweet-content", this);
    const status = element('[role="status"]', content);
    const frame = document.createElement("iframe");
    frame.title = "Original post on X";
    frame.referrerPolicy = "no-referrer";
    frame.sandbox.add(
      "allow-scripts",
      "allow-same-origin",
      "allow-popups",
      "allow-popups-to-escape-sandbox",
    );
    frame.allowFullscreen = true;
    frame.inert = true;
    frame.src = embedOrigin + "/embed/Tweet.html?dnt=true&conversation=none&id=" + this.dataset.id;
    status.textContent = "Loading post from X…";

    const unavailable = () => {
      this.stop?.();
      status.textContent = "The X preview is unavailable.";
    };
    const timeout = window.setTimeout(unavailable, 15000);

    // X's cross-origin frame reports its content height and whether the post is available.
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== embedOrigin || event.source !== frame.contentWindow) return;
      const update = event.data?.["twttr.embed"];
      if (update?.method === "twttr.private.no_results") return unavailable();
      if (update?.method === "twttr.private.resize") {
        const height = Number(update.params?.[0]?.height);
        if (Number.isFinite(height) && height > 0)
          frame.style.height = Math.min(Math.ceil(height), 4000) + "px";
      }
      if (update?.method === "twttr.private.rendered") {
        clearTimeout(timeout);
        frame.inert = false;
        content.classList.add("tweet-ready");
        status.textContent = "";
      }
    };
    this.stop = () => {
      clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      frame.onerror = null;
      frame.remove();
      content.classList.remove("tweet-ready");
      this.stop = undefined;
    };
    frame.onerror = unavailable;
    window.addEventListener("message", onMessage);
    content.prepend(frame);
  }
}

customElements.define("amarre-tweet", OriginalTweet);
