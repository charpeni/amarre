// A text action at rest, an inline search field while editing.
class GardenSearch extends HTMLElement {
  private releaseViewport?: () => void;

  connectedCallback() {
    if (this.firstElementChild) return;
    this.innerHTML = `
      <button type="button" class="search-invitation" aria-expanded="false">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>
        Search
      </button>
      <div class="search-edit" role="search" hidden>
        <label><span class="garden-sr">Search saved posts</span><input id="field-search" type="search" placeholder="Search your saves" autocomplete="off" enterkeyhint="search" spellcheck="false"></label>
        <button type="button" class="search-cancel">Cancel</button>
      </div>`;
    const trigger = this.querySelector<HTMLButtonElement>(".search-invitation")!;
    const editor = this.querySelector<HTMLElement>(".search-edit")!;
    const input = this.querySelector("input")!;
    trigger.setAttribute("aria-controls", input.id);
    const open = () => {
      trigger.hidden = true;
      editor.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      input.focus();
    };
    const close = () => {
      if (input.value) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      editor.hidden = true;
      trigger.hidden = false;
      trigger.setAttribute("aria-expanded", "false");
      trigger.focus();
    };
    trigger.addEventListener("click", open);
    this.querySelector<HTMLButtonElement>(".search-cancel")!.addEventListener("click", close);
    input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Enter") {
        event.preventDefault();
        input.blur();
      }
    });
    // Mobile Safari can leave the layout viewport taller than the visible
    // area while the software keyboard is open.
    const viewport = window.visualViewport;
    const scene = this.closest<HTMLElement>(".garden");
    if (viewport && scene) {
      const fit = () => {
        if (document.activeElement === input && viewport.scale === 1) {
          scene.style.setProperty("--garden-height", viewport.height + "px");
        } else {
          scene.style.removeProperty("--garden-height");
        }
      };
      const release = () => {
        viewport.removeEventListener("resize", fit);
        scene.style.removeProperty("--garden-height");
      };
      input.addEventListener("focus", () => {
        fit();
        viewport.addEventListener("resize", fit);
      });
      input.addEventListener("blur", release);
      this.releaseViewport = release;
    }
    input.value = this.getAttribute("query") || "";
    if (input.value) {
      trigger.hidden = true;
      editor.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
    }
  }

  disconnectedCallback() {
    this.releaseViewport?.();
  }
}

if (!customElements.get("garden-search")) customElements.define("garden-search", GardenSearch);
