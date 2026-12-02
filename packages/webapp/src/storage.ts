export const notesKey = "amarre-learning-desk.v1";

export const ownerKey = "amarre.local.owner.v1";

// Move only this origin's two known keys. Existing Amarre values always take precedence.
const previousKeys = {
  [notesKey]: "folio-learning-desk.v1",
  [ownerKey]: "folio.local.owner.v1",
};

export function readStoredValue(key: keyof typeof previousKeys): string | null {
  const current = localStorage.getItem(key);
  if (current !== null) return current;

  const previous = localStorage.getItem(previousKeys[key]);
  if (previous !== null) {
    try {
      localStorage.setItem(key, previous);
      localStorage.removeItem(previousKeys[key]);
    } catch {
      // The browser may be out of storage. Use the existing value and retry next time.
    }
  }
  return previous;
}

export function forgetOwnerToken() {
  localStorage.removeItem(previousKeys[ownerKey]);
  localStorage.removeItem(ownerKey);
}
