import { esc } from "./graph.js";

export interface Choice {
  value: string;
  label: string;
}

export function picker(id: string, label: string, options: Choice[], value: string) {
  return (
    `<amarre-picker id="${esc(id)}" label="${esc(label)}" value="${esc(value)}">` +
    options.map((o) => `<span data-value="${esc(o.value)}">${esc(o.label)}</span>`).join("") +
    "</amarre-picker>"
  );
}

export class Picker extends HTMLElement {
  private trigger = document.createElement("button");
  private list = document.createElement("div");
  private choices: Choice[] = [];
  private selected = "";
  private active = -1;
  private opened?: AbortController;
  private typedPrefix = "";
  private typedAt = 0;

  connectedCallback() {
    if (this.contains(this.trigger)) return;
    const initial = [...this.querySelectorAll<HTMLElement>("[data-value]")].map((el) => ({
      value: el.dataset.value!,
      label: el.textContent ?? "",
    }));
    this.trigger.type = "button";
    this.trigger.id = this.id + "-trigger";
    this.trigger.className = "picker-trigger";
    this.trigger.setAttribute("role", "combobox");
    const label = this.getAttribute("label");
    if (label) this.trigger.setAttribute("aria-label", label);
    this.trigger.setAttribute("aria-controls", this.id + "-list");
    this.trigger.setAttribute("aria-expanded", "false");
    this.list.id = this.id + "-list";
    this.list.className = "picker-list";
    this.list.setAttribute("role", "listbox");
    const fieldLabel = this.trigger.labels?.[0];
    if (fieldLabel) {
      fieldLabel.id ||= this.id + "-label";
      this.list.setAttribute("aria-labelledby", fieldLabel.id);
    } else this.list.setAttribute("aria-label", label || "Options");
    this.list.hidden = true;
    if ("showPopover" in this.list) this.list.setAttribute("popover", "manual");
    this.replaceChildren(this.trigger, this.list);
    this.setOptions(initial, this.getAttribute("value") ?? initial[0]?.value ?? "");
    this.trigger.onclick = () => (this.opened ? this.close() : this.open());
    this.trigger.onkeydown = (event) => this.keydown(event);
    this.trigger.onblur = () => this.close();
    // Keep focus on the combobox while the pointer selects an option.
    this.list.onmousedown = (event) => event.preventDefault();
    this.list.onclick = (event) => {
      const item = (event.target as Element).closest<HTMLElement>('[role="option"]');
      if (item) this.commit(Number(item.dataset.index));
    };
  }

  disconnectedCallback() {
    this.close();
  }

  override focus(options?: FocusOptions) {
    this.trigger.focus(options);
  }

  get value() {
    return this.selected;
  }

  set value(value: string) {
    const match = this.choices.find((o) => o.value === value);
    this.selected = match?.value ?? "";
    this.trigger.textContent =
      match?.label ?? this.getAttribute("placeholder") ?? "Choose an option";
  }

  set disabled(value: boolean) {
    this.toggleAttribute("disabled", value);
    this.trigger.disabled = value || !this.choices.length;
    if (this.trigger.disabled) this.close();
  }

  setOptions(options: Choice[], value = options[0]?.value ?? "") {
    const highlighted = this.opened ? this.choices[this.active]?.value : undefined;
    this.close();
    this.choices = options;
    this.value = value;
    this.trigger.disabled = this.hasAttribute("disabled") || !options.length;
    if (highlighted !== undefined && !this.trigger.disabled) {
      this.open();
      const index = options.findIndex((option) => option.value === highlighted);
      if (index >= 0) this.highlight(index);
    }
  }

  private open() {
    if (this.opened || this.trigger.disabled) return;
    const { signal } = (this.opened = new AbortController());
    this.list.replaceChildren(
      ...this.choices.map((choice, index) => {
        const item = document.createElement("div");
        item.id = this.list.id + "-" + index;
        item.dataset.index = String(index);
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(choice.value === this.selected));
        item.textContent = choice.label;
        return item;
      }),
    );
    this.trigger.focus({ preventScroll: true });
    this.list.hidden = false;
    this.list.showPopover?.();
    this.trigger.setAttribute("aria-expanded", "true");
    this.position();
    this.highlight(
      Math.max(
        0,
        this.choices.findIndex((o) => o.value === this.selected),
      ),
    );
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!this.contains(event.target as Node)) this.close();
      },
      { capture: true, signal },
    );
    document.addEventListener(
      "scroll",
      (event) => {
        if (!this.list.contains(event.target as Node)) this.position();
      },
      { capture: true, signal },
    );
    window.addEventListener("resize", () => this.position(), { signal });
    window.visualViewport?.addEventListener("resize", () => this.position(), { signal });
  }

  private position() {
    const rect = this.trigger.getBoundingClientRect();
    const height = window.visualViewport?.height ?? innerHeight;
    const below = height - rect.bottom - 10;
    const above = rect.top - 10;
    const up = below < Math.min(this.choices.length * 44 + 10, 288) && above > below;
    this.list.style.width = Math.min(Math.max(rect.width, 168), innerWidth - 16) + "px";
    this.list.style.left =
      Math.max(8, Math.min(rect.left, innerWidth - this.list.offsetWidth - 8)) + "px";
    this.list.style.maxHeight = Math.max(44, Math.min(288, up ? above : below)) + "px";
    this.list.style.top = (up ? rect.top - this.list.offsetHeight - 4 : rect.bottom + 4) + "px";
  }

  private highlight(index: number) {
    this.list.children[this.active]?.classList.remove("active");
    this.active = index;
    const item = this.list.children[index] as HTMLElement;
    item.classList.add("active");
    this.trigger.setAttribute("aria-activedescendant", item.id);
    const top = item.offsetTop;
    if (top < this.list.scrollTop) this.list.scrollTop = top;
    else if (top + item.offsetHeight > this.list.scrollTop + this.list.clientHeight)
      this.list.scrollTop = top + item.offsetHeight - this.list.clientHeight;
  }

  private close() {
    if (!this.opened) return;
    this.opened.abort();
    this.opened = undefined;
    if (this.list.isConnected) this.list.hidePopover?.();
    this.list.hidden = true;
    this.trigger.setAttribute("aria-expanded", "false");
    this.trigger.removeAttribute("aria-activedescendant");
    this.typedPrefix = "";
  }

  private commit(index: number) {
    const value = this.choices[index]?.value;
    this.close();
    if (value === undefined || value === this.selected) return;
    this.value = value;
    this.dispatchEvent(new Event("change", { bubbles: true }));
  }

  private keydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    const key = event.key;
    if (key === "Escape" && this.opened) {
      this.close();
      event.stopPropagation();
    } else if (key === "Enter" || key === " ") {
      if (this.opened) this.commit(this.active);
      else this.open();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
      const wasOpen = !!this.opened;
      this.open();
      const last = this.choices.length - 1;
      if (key === "Home") this.highlight(0);
      else if (key === "End") this.highlight(last);
      else if (wasOpen)
        this.highlight(Math.min(last, Math.max(0, this.active + (key === "ArrowDown" ? 1 : -1))));
    } else if (key.length === 1) {
      this.open();
      const now = performance.now();
      this.typedPrefix = (now - this.typedAt < 700 ? this.typedPrefix : "") + key.toLowerCase();
      this.typedAt = now;
      const match = this.choices.findIndex((o) =>
        o.label.toLowerCase().startsWith(this.typedPrefix),
      );
      if (match >= 0) this.highlight(match);
    } else return;
    event.preventDefault();
  }
}

customElements.define("amarre-picker", Picker);
