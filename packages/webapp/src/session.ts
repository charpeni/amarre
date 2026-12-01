const signoutKey = "amarre.browser.unpaired";

export function watchPairing() {
  // Safari may restore a whole document, including filled settings fields, on Back.
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) document.documentElement.hidden = true;
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) location.reload();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === signoutKey) location.replace("/");
  });

  window.addEventListener("focus", checkPairing);
  document.addEventListener("visibilitychange", checkPairing);
}

export async function checkPairing() {
  if (document.hidden) return;
  try {
    const response = await fetch("/api/session", { cache: "no-store" });
    if (response.status === 401) location.replace("/");
  } catch {
    // A temporary network interruption can recover on the next session check.
  }
}

export function leavePairedApp() {
  try {
    localStorage.setItem(signoutKey, String(Date.now()));
  } finally {
    location.replace("/");
  }
}
