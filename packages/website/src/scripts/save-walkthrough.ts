import { initExamplePicker } from "./example-picker";

const demo = document.querySelector<HTMLElement>(".walkthrough");
const picker = document.querySelector<HTMLElement>("[data-example-picker]");

if (demo && picker) {
  const groups = [...demo.querySelectorAll<HTMLElement>(".sheets[data-example]")];
  const sources = [...demo.querySelectorAll<HTMLElement>(".post[data-example]")];
  const steps = [...demo.querySelectorAll<HTMLButtonElement>("[data-step]")];
  const sceneGroup = demo.querySelector<HTMLElement>("#walk-scenes")!;
  const heroPlay = document.querySelector<HTMLAnchorElement>("[data-play-walkthrough]")!;
  const player = demo.querySelector<HTMLElement>(".player")!;
  const send = demo.querySelector<HTMLButtonElement>(".send")!;
  const play = demo.querySelector<HTMLButtonElement>(".play")!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let scenes: HTMLElement[] = [];
  let frames: { stage: number; view: HTMLElement }[] = [];
  let phaseButtons: HTMLButtonElement[] = [];
  let current = 0;
  let timer = 0;
  let started = 0;
  let remaining = 0;
  let playing = false;
  let finished = false;
  let transfer: Animation | undefined;
  let cueObserver: IntersectionObserver | undefined;

  function dismissCue() {
    cueObserver?.disconnect();
    send.classList.remove("attention");
  }

  function cancelTransfer() {
    transfer?.cancel();
    transfer = undefined;
  }

  function deliverPost() {
    const receipt = scenes[0].querySelector<HTMLElement>("[data-receipt]")!;
    // Both anchors belong to Amarre, even when X replaces the post with an iframe.
    const from = sources
      .find(
        (source) => source.dataset.example === document.documentElement.dataset.walkthroughExample,
      )!
      .getBoundingClientRect();
    const to = receipt.getBoundingClientRect();
    const stacked = from.bottom <= player.getBoundingClientRect().top;
    const originTop = stacked
      ? Math.max(from.top, from.bottom - to.height - 32)
      : from.top + Math.min(40, from.height / 4);
    if (originTop < 0 || to.bottom > document.documentElement.clientHeight || to.top < 0) {
      player.scrollIntoView({ block: "start", behavior: "instant" });
    }
    demo!.classList.add("has-receipt");
    if (reduced.matches) return;
    const left = Math.max(from.left, from.right - to.width - 12);
    const dx = left - to.left;
    const dy = originTop - to.top;
    const origin = `translate(${dx}px, ${dy}px) scale(.92)`;
    transfer = receipt.animate(
      [
        { transform: origin, opacity: 0 },
        { transform: origin, opacity: 1, offset: 0.16, easing: "cubic-bezier(.65,0,.35,1)" },
        { transform: "none", opacity: 1 },
      ],
      { duration: 700, fill: "backwards" },
    );
  }

  function show(index: number) {
    cancelTransfer();
    demo!.classList.remove("has-receipt");
    current = index;
    const { stage, view } = frames[index];
    remaining = Number(view.dataset.duration);
    scenes.forEach((scene, i) => {
      scene.hidden = i !== stage;
      scene.classList.toggle("animate", playing && i === stage);
      if (scene.hidden) scene.querySelector("details")?.removeAttribute("open");
    });
    for (const frame of frames) {
      if (!frame.view.dataset.phase) continue;
      frame.view.hidden = frame.view !== view;
      if (frame.view.hidden) frame.view.querySelector("details")?.removeAttribute("open");
    }
    phaseButtons.forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.seek === view.dataset.phase)),
    );
    steps.forEach((step, i) => step.setAttribute("aria-pressed", String(i === stage)));
  }

  function updatePlayer() {
    const label = playing ? "Pause" : finished ? "Replay" : "Play";
    play.querySelector("span")!.textContent = label;
    play.setAttribute("aria-label", label + " walkthrough");
    demo!.classList.toggle("playing", playing);
  }

  function pause() {
    if (playing) remaining = Math.max(0, remaining - (performance.now() - started));
    window.clearTimeout(timer);
    if (transfer?.playState === "running") transfer.pause();
    playing = false;
    updatePlayer();
  }

  function advance() {
    started = performance.now();
    timer = window.setTimeout(() => {
      if (current === frames.length - 1) {
        finished = true;
        pause();
      } else {
        show(current + 1);
        advance();
      }
    }, remaining);
  }

  function start() {
    sceneGroup.setAttribute("aria-live", "off");
    if (finished) show(0);
    finished = false;
    playing = true;
    if (current === 0) {
      if (!transfer) deliverPost();
      else if (transfer.playState === "paused") transfer.play();
    }
    scenes[frames[current].stage].classList.add("animate");
    updatePlayer();
    advance();
  }

  const words = groups.map((group) => group.dataset.example!);

  function selectExample(id: string) {
    const index = words.indexOf(id);
    if (index < 0) return;
    pause();
    finished = false;
    sceneGroup.setAttribute("aria-live", "off");
    document.documentElement.dataset.walkthroughExample = id;
    scenes = [...groups[index].querySelectorAll<HTMLElement>("[data-scene]")];
    frames = scenes.flatMap((scene, stage) => {
      const phases = [...scene.querySelectorAll<HTMLElement>("[data-phase]")];
      return (phases.length ? phases : [scene]).map((view) => ({ stage, view }));
    });
    phaseButtons = [...groups[index].querySelectorAll<HTMLButtonElement>("[data-seek]")];
    scenes.forEach((scene) => scene.querySelector("details")?.removeAttribute("open"));
    try {
      sessionStorage.setItem(picker!.dataset.storageKey!, id);
    } catch {
      /* Manual selection also works without storage. */
    }
    show(0);
    updatePlayer();
  }

  demo.classList.add("enhanced");
  const initial = document.documentElement.dataset.walkthroughExample ?? words[0];
  selectExample(initial);
  initExamplePicker(picker, initial, (id) => {
    selectExample(id);
    const url = new URL(location.href);
    if (url.searchParams.has("example")) {
      url.searchParams.set("example", id);
      history.replaceState(null, "", url);
    }
  });
  play.addEventListener("click", () => {
    if (playing) pause();
    else start();
  });

  function restart() {
    pause();
    finished = false;
    show(0);
    start();
  }

  heroPlay.addEventListener("click", restart);
  send.addEventListener("click", () => {
    dismissCue();
    restart();
  });

  function seek(index: number) {
    pause();
    finished = false;
    sceneGroup.setAttribute("aria-live", "polite");
    show(index);
    updatePlayer();
  }

  steps.forEach((step, stage) =>
    step.addEventListener("click", () => {
      seek(frames.findIndex((frame) => frame.stage === stage));
    }),
  );
  demo.querySelectorAll<HTMLButtonElement>("[data-seek]").forEach((button) =>
    button.addEventListener("click", () => {
      seek(frames.findIndex((frame) => frame.view.dataset.phase === button.dataset.seek));
    }),
  );
  demo.querySelectorAll("details").forEach((details) =>
    details.addEventListener("toggle", () => {
      if (details.open && playing) pause();
    }),
  );
  if ("IntersectionObserver" in window) {
    cueObserver = new IntersectionObserver(
      ([entry]) => {
        if (entry.intersectionRatio < 0.8) return;
        send.classList.add("attention");
        cueObserver?.disconnect();
      },
      { threshold: 0.8 },
    );
    cueObserver.observe(send);
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && playing) pause();
    }).observe(player);
  } else send.classList.add("attention");
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) {
      pause();
      cancelTransfer();
    }
  });
}
