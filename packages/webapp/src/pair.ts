import "./painting.js";
import { forgetOwnerToken, ownerKey, readStoredValue } from "./storage.js";

const form = document.querySelector<HTMLFormElement>("#pair")!;
const error = document.querySelector<HTMLElement>("#error")!;
const submit = form.querySelector("button")!;
const code = form.querySelector("input")!;

async function pair(path: string, body: object, token?: string) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error((await response.json()).error || "Pairing failed.");
  if (!(await fetch("/api/session", { cache: "no-store" })).ok)
    throw Error("Allow cookies for this Amarre server, then try again.");
  try {
    forgetOwnerToken();
  } catch {
    /* The session uses an HTTP-only cookie. */
  }
  location.reload();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submit.disabled = true;
  error.textContent = "";
  try {
    await pair("/api/pair", { code: code.value.trim().toLowerCase(), browser: true });
  } catch (e) {
    error.textContent = e instanceof Error ? e.message : "Could not reach Amarre.";
    submit.disabled = false;
  }
});

// Exchange a previously issued owner token before showing any part of the app.
try {
  const old = readStoredValue(ownerKey);
  if (old) await pair("/api/session", {}, old);
} catch {
  /* Stale credentials leave this device on the pairing screen. */
}
