// The paired HTML response carries the same initial data as the corresponding JSON endpoint.
export function takeInitialState<T>(): T | undefined {
  const state = document.getElementById("initial-state");
  if (!state) return;
  state.remove();
  return JSON.parse(state.textContent!) as T;
}
