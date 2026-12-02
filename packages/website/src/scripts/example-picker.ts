export function initExamplePicker(
  root: HTMLElement,
  initial: string,
  onChoose: (id: string) => void,
) {
  const trigger = root.querySelector<HTMLButtonElement>(".trigger")!;
  const word = trigger.querySelector<HTMLElement>("[data-example-word]")!;
  const menu = root.querySelector<HTMLElement>("[role=menu]")!;
  const options = [...menu.querySelectorAll<HTMLButtonElement>("[data-choice]")];
  let selected = initial;

  function display(id: string) {
    selected = id;
    word.textContent = id;
    trigger.setAttribute("aria-label", `${id}, choose a walkthrough example`);
    for (const option of options)
      option.setAttribute("aria-checked", String(option.dataset.choice === id));
  }

  function openMenu() {
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    options.find((option) => option.dataset.choice === selected)?.focus();
  }

  function closeMenu() {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }

  display(initial);
  trigger.disabled = false;
  trigger.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      openMenu();
    }
  });
  for (const option of options) {
    option.addEventListener("click", () => {
      const id = option.dataset.choice!;
      closeMenu();
      if (id !== selected) {
        display(id);
        onChoose(id);
      }
      trigger.focus({ preventScroll: true });
    });
  }
  menu.addEventListener("keydown", (event) => {
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "ArrowDown":
        options[(index + 1) % options.length].focus();
        break;
      case "ArrowUp":
        options[(index + options.length - 1) % options.length].focus();
        break;
      case "Home":
        options[0].focus();
        break;
      case "End":
        options[options.length - 1].focus();
        break;
      case "Escape":
        closeMenu();
        trigger.focus();
        break;
      default: {
        if (
          event.key.length !== 1 ||
          event.key === " " ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        const match = options.find((option) =>
          option.dataset.choice!.startsWith(event.key.toLowerCase()),
        );
        if (!match) return;
        match.focus();
      }
    }
    event.preventDefault();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !root.contains(event.target as Node)) closeMenu();
  });
  root.addEventListener("focusout", (event) => {
    if (!root.contains(event.relatedTarget as Node | null)) closeMenu();
  });
}
