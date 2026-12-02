// Size the painting to the screen. Browser chrome, the keyboard and expanding forms
// can change the viewport without changing the canvas behind the page.
function sizePainting() {
  document.documentElement.style.setProperty(
    "--painting-height",
    Math.max(screen.height, innerHeight) + "px",
  );
}

sizePainting();
window.addEventListener("resize", sizePainting);
