import { takeInitialState } from "./initial-state.js";
import "./painting.js";
import "./picker.js";
import type { Picker } from "./picker.js";
import { element, errorMessage } from "./dom.js";
import { checkPairing, watchPairing } from "./session.js";

watchPairing();
window.setInterval(checkPairing, 4500);

interface Settings {
  configured: boolean;
  detectedTools?: string[];
  provider: string;
  model: string;
  defaults: Record<string, string>;
  suggestions: Record<string, string[]>;
  localChoices: { id: string; name: string; sizeGB: string }[];
  speech: string;
  ollamaUrl: string;
  localModels: Record<
    string,
    "missing" | "installed" | "downloading" | "failed" | "needs-runtime" | "weights-only"
  >;
  chatgptConnected: boolean;
  chatgptAccount: string;
  chatgptAccounts: { id: string; label: string }[];
  backgroundConsent: boolean;
}

const hints: Record<string, string> = {
  local: "Qwen summarizes and classifies saves on this server.",
  ollama: "Amarre sends extracted text to the Ollama server you choose.",
  openai:
    "Amarre sends extracted text to the OpenAI API. Usage is billed to your API organization.",
  xai: "Amarre sends extracted post text to Grok using your xAI API key. Your xAI account pays for usage.",
  anthropic:
    "Amarre sends extracted text to Claude using your Console key. Eligible Claude subscribers can claim monthly API credits in Console.",
  chatgpt:
    "Connect a personal ChatGPT account with plan access. Amarre sends extracted text to OpenAI when you save or retry a post.",
  "opencode-go":
    "Use your Go key to classify the post and select a passage from its text as the summary. These decision requests use your Go allowance.",
  glm: "Amarre sends extracted text to the Z.ai general API. Use a funded API key. Z.ai reserves its GLM Coding Plan for supported coding tools.",
};
const form = element<HTMLFormElement>("#preferences"),
  provider = element<Picker>("#provider"),
  modes = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="mode"]')),
  localModel = element<Picker>("#local-model"),
  ollamaUrl = element<HTMLInputElement>("#ollama-url"),
  ollamaModel = element<Picker>("#ollama-model"),
  loadOllama = element<HTMLButtonElement>("#load-ollama"),
  ollamaStatus = element("#ollama-status"),
  model = element<HTMLInputElement>("#model"),
  modelChoice = element<Picker>("#model-choice"),
  refreshModels = element<HTMLButtonElement>("#refresh-models"),
  modelStatus = element("#model-status"),
  key = element<HTMLInputElement>("#key"),
  speech = element<Picker>("#speech"),
  speechKey = element<HTMLInputElement>("#speech-key"),
  planModel = element<Picker>("#plan-model"),
  consent = element<HTMLInputElement>("#consent"),
  account = element<Picker>("#account"),
  submit = element<HTMLButtonElement>("#next"),
  back = element<HTMLButtonElement>("#back"),
  connect = element<HTMLButtonElement>("#connect"),
  disconnect = element<HTMLButtonElement>("#disconnect"),
  error = element("#error"),
  loading = element("#loading");
let settings: Settings;
let page = 0;
let catalogRequest = 0;
let ollamaRevision = 0;
let saving = false;
const loopback = location.origin === "http://127.0.0.1:1455";

function mode() {
  return modes.find((radio) => radio.checked)?.value || "";
}

function selectedProvider() {
  const choice = mode();
  return choice === "hosted" ? provider.value : choice;
}

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function request<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    credentials: "same-origin",
    ...(body
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  if (res.status === 401) {
    location.replace("/");
    throw Error("Pair this device first.");
  }
  const result = await res.json();
  if (!res.ok) throw new RequestError(result.error || "Could not reach your server.", res.status);
  return result;
}

const customModel = "$custom";
let apiRevision = 0;
let userPicked = false;
let rejectedKey = "";
let pendingCheck: Promise<void> | undefined;

function checkApiModels() {
  pendingCheck = loadApiModels();
}

function modelChoices(ids: string[], recommended: string | null, selected: string) {
  const values = new Set([...(recommended ? [recommended] : []), ...ids]);
  if (selected && selected !== customModel) values.add(selected);
  modelChoice.setOptions(
    [
      ...(!recommended && !selected ? [{ value: "", label: "Choose a summary model" }] : []),
      ...Array.from(values, (value) => ({
        value,
        label: value === recommended ? value + " · Recommended" : value,
      })),
      { value: customModel, label: "Enter a custom model ID…" },
    ],
    selected || recommended || "",
  );
  element("#custom-model-field").hidden = modelChoice.value !== customModel;
}

function chosenModel() {
  return modelChoice.value === customModel ? model.value.trim() : modelChoice.value;
}

function hasCatalogKey() {
  return (
    selectedProvider() === "opencode-go" ||
    Boolean(key.value.trim()) ||
    selectedProvider() === settings.provider
  );
}

async function loadApiModels() {
  const providerId = selectedProvider();
  if (!hasCatalogKey()) {
    modelStatus.textContent = "Enter an API key to load this provider’s models.";
    return;
  }
  const revision = ++apiRevision;
  rejectedKey = "";
  refreshModels.disabled = true;
  modelStatus.textContent = "Loading available models…";
  try {
    const { models, recommended, keyChecked } = await request<{
      models: string[];
      recommended: string | null;
      keyChecked: boolean;
    }>("/api/provider/models", { provider: providerId, key: key.value.trim() });
    if (revision !== apiRevision) return;
    const keep = userPicked || (providerId === settings.provider && !!settings.model);
    const selected = keep
      ? modelChoice.value
      : models.length
        ? recommended || (models.length === 1 ? models[0] : "")
        : modelChoice.value;
    modelChoices(
      models.length ? models : settings.suggestions[providerId],
      models.length ? recommended : settings.defaults[providerId],
      selected,
    );
    let listInfo = models.length
      ? `${models.length} available summary ${models.length === 1 ? "model" : "models"}.`
      : "The catalog listed no compatible models. Showing Amarre’s suggestions.";
    if (models.length && !recommended)
      listInfo += " Your account lists none of the suggested models.";
    modelStatus.textContent = keyChecked
      ? "Key accepted. " + listInfo
      : "Public catalog. " + listInfo + " Enter your Go key to check subscription access.";
  } catch (e) {
    if (revision === apiRevision) {
      modelStatus.textContent = errorMessage(e);
      if (e instanceof RequestError && e.status === 422) rejectedKey = errorMessage(e);
    }
  } finally {
    if (revision === apiRevision) refreshModels.disabled = false;
  }
}

modelChoice.onchange = () => {
  userPicked = true;
  element("#custom-model-field").hidden = modelChoice.value !== customModel;
  if (modelChoice.value === customModel) model.focus();
};
key.oninput = () => {
  ++apiRevision;
  pendingCheck = undefined;
  rejectedKey = "";
  refreshModels.disabled = false;
  modelStatus.textContent = "";
};
key.onchange = () => {
  if (hasCatalogKey()) checkApiModels();
};
refreshModels.onclick = () => checkApiModels();

async function loadModels() {
  const revision = ++catalogRequest;
  planModel.setOptions([]);
  if (!settings.chatgptConnected || selectedProvider() !== "chatgpt") return;
  try {
    const { models } = await request<{ models: { id: string; name: string }[] }>(
      "/api/chatgpt/models",
    );
    if (revision !== catalogRequest || selectedProvider() !== "chatgpt") return;
    const ranked = settings.suggestions.chatgpt.flatMap((id) => models.filter((m) => m.id === id));
    const preferred = ranked[0];
    const saved = settings.provider === "chatgpt" && models.find((m) => m.id === settings.model);
    planModel.setOptions(
      [...new Set([...ranked, ...models])].map((m) => ({
        value: m.id,
        label: m.name + (m === preferred ? " · Recommended" : ""),
      })),
      (saved || preferred || models[0])?.id,
    );
    if (!models.length) error.textContent = "This account has no models available for Amarre.";
  } catch (e) {
    if (revision === catalogRequest) error.textContent = errorMessage(e);
  }
}

function providerFields() {
  const id = selectedProvider(),
    plan = id === "chatgpt",
    api = mode() === "hosted" && Boolean(id) && !plan;
  key.value = "";
  ++apiRevision;
  pendingCheck = undefined;
  rejectedKey = "";
  userPicked = false;
  model.value = "";
  modelStatus.textContent = "";
  refreshModels.disabled = false;
  if (api) {
    const recommended = settings.defaults[id];
    modelChoices(
      settings.suggestions[id],
      recommended,
      id === settings.provider ? settings.model || recommended : recommended,
    );
    if (hasCatalogKey()) checkApiModels();
  }
  element("#summary-hint").textContent = hints[id] || "";
  element("#hosted-fields").hidden = mode() !== "hosted";
  element("#local-fields").hidden = id !== "local";
  element("#ollama-fields").hidden = id !== "ollama";
  element("#api-fields").hidden = !api;
  element("#plan-fields").hidden = !plan;
  element("#key-hint").textContent =
    id === settings.provider
      ? "Leave blank to keep the saved key."
      : "The key is stored on your Amarre server.";
  const active = settings.chatgptAccounts.find((option) => option.id === settings.chatgptAccount);
  element("#connection").textContent = active
    ? `Connected to ${active.label}.`
    : "Connect on a computer with a loopback connection to your server.";
  element("#tunnel").hidden = loopback || settings.chatgptConnected;
  connect.hidden = !loopback;
  account.setOptions(
    [
      ...settings.chatgptAccounts.map((a) => ({ value: a.id, label: a.label })),
      { value: "", label: "Add a ChatGPT account" },
    ],
    settings.chatgptAccount,
  );
  element("#accounts").hidden = !loopback || settings.chatgptAccounts.length === 0;
  disconnect.hidden = !settings.chatgptConnected || !plan;
  error.textContent = "";
  void loadModels();
}

function showDownloads() {
  for (const kind of ["summary", "speech"] as const) {
    const selected = settings.localChoices.find((option) => option.id === localModel.value)!;
    const state = settings.localModels[kind === "summary" ? selected.id : kind];
    const button = element<HTMLButtonElement>(`#download-${kind}`);
    if (kind === "summary")
      button.textContent = `Download ${selected.name} · ${selected.sizeGB} GB`;
    const needsRuntime = state === "needs-runtime" || state === "weights-only";
    element(`#${kind}-runtime-help`).hidden = !needsRuntime;
    button.hidden = state === "installed" || needsRuntime;
    button.disabled = state === "downloading";
    element(`#${kind}-status`).textContent = {
      "needs-runtime":
        kind === "summary"
          ? "Install llama-cli on this computer before downloading Qwen, or choose Ollama or an AI provider. Until Qwen is ready, saves keep a source excerpt."
          : "Install whisper-cli before downloading Whisper, or choose another speech option.",
      "weights-only":
        kind === "summary"
          ? "The Qwen weights are here. Install llama-cli to summarize with them."
          : "The Whisper weights are here. Install whisper-cli to transcribe audio.",
      installed:
        kind === "summary" ? "Qwen is ready to summarize." : "Whisper is ready to transcribe.",
      downloading: "Downloading to your server…",
      failed: "Download failed. Check server storage and connectivity, then try again.",
      missing:
        kind === "summary"
          ? "Download the model now, or install it later in settings. Until then, saves keep a source excerpt."
          : "Download the speech model to transcribe audio. You can install it later in settings.",
    }[state];
  }
}

for (const kind of ["summary", "speech"] as const) {
  const button = element<HTMLButtonElement>(`#download-${kind}`);
  button.onclick = async () => {
    button.disabled = true;
    try {
      settings.localModels = await request<Settings["localModels"]>("/api/local-models/install", {
        kind: kind === "summary" ? localModel.value : kind,
      });
    } catch (e) {
      error.textContent = errorMessage(e);
    } finally {
      showDownloads();
    }
  };
}
let checkingDownloads = false;
window.setInterval(async () => {
  if (
    document.hidden ||
    checkingDownloads ||
    !settings ||
    !Object.values(settings.localModels).includes("downloading")
  )
    return;
  checkingDownloads = true;
  try {
    settings.localModels = (await request<Settings>("/api/summary-settings")).localModels;
    showDownloads();
  } catch (e) {
    error.textContent = errorMessage(e);
  } finally {
    checkingDownloads = false;
  }
}, 3000);

ollamaUrl.oninput = () => {
  ++ollamaRevision;
  ollamaModel.setOptions([]);
  ollamaModel.disabled = true;
  ollamaStatus.textContent = "";
  loadOllama.disabled = false;
};
loadOllama.onclick = async () => {
  const revision = ++ollamaRevision;
  const previous = ollamaModel.value;
  ollamaModel.setOptions([]);
  ollamaModel.disabled = true;
  loadOllama.disabled = true;
  ollamaStatus.textContent = "Checking your Ollama server…";
  try {
    const { models } = await request<{ models: string[] }>("/api/ollama/models", {
      ollamaUrl: ollamaUrl.value.trim(),
    });
    if (revision !== ollamaRevision) return;
    const ranked = settings.suggestions.ollama.filter((id) => models.includes(id));
    const preferred = ranked[0];
    ollamaModel.setOptions(
      [
        { value: "", label: "Choose an installed model" },
        ...[...new Set([...ranked, ...models])].map((name) => ({
          value: name,
          label: name + (name === preferred ? " · Recommended" : ""),
        })),
      ],
      models.includes(previous) ? previous : preferred || (models.length === 1 ? models[0] : ""),
    );
    ollamaModel.disabled = !models.length;
    ollamaStatus.textContent = models.length
      ? ""
      : "No local models found. Install a text model in Ollama, then load this list again.";
  } catch (e) {
    if (revision === ollamaRevision) ollamaStatus.textContent = errorMessage(e);
  } finally {
    if (revision === ollamaRevision) loadOllama.disabled = false;
  }
};

function speechFields() {
  const cloud = speech.value === "elevenlabs";
  element("#speech-hint").textContent = cloud
    ? "Amarre sends the extracted audio track to ElevenLabs Scribe. Your ElevenLabs account pays for transcription."
    : speech.value === "whisper"
      ? "Whisper transcribes audio on this server."
      : "Amarre can still read captions and on-screen text.";
  element("#whisper-fields").hidden = speech.value !== "whisper";
  element("#speech-fields").hidden = !cloud;
  element("#speech-key-hint").textContent =
    settings.speech === "elevenlabs"
      ? "Leave blank to keep the saved key."
      : "Use an ElevenLabs key with speech-to-text access.";
  if (!cloud) speechKey.value = "";
}

function show(step: number) {
  page = step;
  const wizard = !settings.configured;
  element("#summary").hidden = wizard && page === 1;
  element("#transcription").hidden = wizard && page === 0;
  element("#step").textContent = wizard ? `Set up Amarre · ${page + 1} of 2` : "Field guide";
  element("#title").textContent = wizard
    ? page === 0
      ? "What should Amarre use to summarize and classify your posts?"
      : "Choose how to read audio"
    : "Summary settings";
  document.title = element("#title").textContent + " · Amarre";
  element("#summary-mode legend").classList.toggle("visually-hidden", wizard);
  back.hidden = !wizard || step === 0;
  submit.textContent = wizard ? (step === 0 ? "Continue" : "Finish setup") : "Save settings";
  element("#cancel").hidden = wizard;
  error.textContent = "";
}

const detectedTools = element("#detected-tools");
detectedTools.addEventListener("click", (event) => {
  const button =
    event.target instanceof HTMLElement &&
    event.target.closest<HTMLButtonElement>("button[data-suggest]");
  if (!button) return;
  for (const radio of modes) radio.checked = radio.value === "hosted";
  provider.value = button.dataset.suggest!;
  providerFields();
  provider.focus();
});

async function load() {
  loading.hidden = false;
  element("#retry").hidden = true;
  try {
    settings = takeInitialState<Settings>() ?? (await request<Settings>("/api/summary-settings"));
    const found = settings.detectedTools ?? [];
    detectedTools.hidden = found.length === 0;
    for (const item of detectedTools.querySelectorAll<HTMLElement>("[data-tool]"))
      item.hidden = !found.includes(item.dataset.tool!);
    const [firstLocal] = settings.localChoices;
    localModel.setOptions(
      settings.localChoices.map((m) => ({
        value: m.id,
        label: m.name + (m === firstLocal ? " · Recommended" : ""),
      })),
      settings.provider === "local" ? settings.model || firstLocal.id : firstLocal.id,
    );
    for (const [id, name] of [
      ["ollama-suggestions", "ollama"],
      ["plan-suggestions", "chatgpt"],
    ]) {
      const [first, ...rest] = settings.suggestions[name];
      element("#" + id).textContent =
        `Suggested for field notes: ${first} (recommended), ${rest.join(", ")}.`;
    }
    const savedMode = ["local", "ollama"].includes(settings.provider)
      ? settings.provider
      : "hosted";
    for (const radio of modes) radio.checked = settings.configured && radio.value === savedMode;
    provider.value = savedMode === "hosted" ? settings.provider : "";
    ollamaUrl.value = settings.ollamaUrl;
    if (settings.provider === "ollama") {
      ollamaModel.setOptions([{ label: settings.model, value: settings.model }]);
      ollamaModel.disabled = false;
    }
    speech.value = settings.speech;
    consent.checked = settings.backgroundConsent;
    providerFields();
    speechFields();
    showDownloads();
    show(0);
    form.hidden = false;
    loading.hidden = true;
  } catch (e) {
    loading.textContent = errorMessage(e);
    element("#retry").hidden = false;
  }
}

localModel.onchange = showDownloads;
provider.onchange = providerFields;
for (const radio of modes) radio.onchange = providerFields;
speech.onchange = speechFields;
back.onclick = () => {
  show(0);
  element("#title").focus();
};
element("#retry").onclick = () => void load();

connect.onclick = async () => {
  connect.disabled = true;
  try {
    const { url } = await request<{ url: string }>("/api/chatgpt/connect", {
      account: account.value,
    });
    sessionStorage.setItem("amarre.plan.return", "1");
    location.assign(url);
  } catch (e) {
    error.textContent = errorMessage(e);
    connect.disabled = false;
  }
};
element("#refresh-plan").onclick = async () => {
  try {
    settings = await request<Settings>("/api/summary-settings");
    consent.checked = settings.backgroundConsent;
    providerFields();
  } catch (e) {
    error.textContent = errorMessage(e);
  }
};
disconnect.onclick = async () => {
  if (!confirm("Revoke this Amarre installation’s ChatGPT access?")) return;
  try {
    const { revoked } = await request<{ revoked: boolean }>("/api/chatgpt/disconnect", {});
    settings = await request<Settings>("/api/summary-settings");
    consent.checked = false;
    providerFields();
    error.textContent = revoked
      ? ""
      : "Disconnected in Amarre. OpenAI could not confirm revocation. Review your connected apps in ChatGPT.";
  } catch (e) {
    error.textContent = errorMessage(e);
  }
};

function validSummary() {
  if (rejectedKey) {
    error.textContent = rejectedKey;
    key.focus();
    return false;
  }
  const id = selectedProvider();
  if (!id) {
    error.textContent =
      mode() === "hosted"
        ? "Choose an AI provider."
        : "Choose what Amarre should use to summarize and classify your posts.";
    (mode() === "hosted" ? provider : modes[0])?.focus();
    return false;
  }
  if (id === "local") return true;
  if (id === "ollama") {
    if (ollamaUrl.value.trim() && ollamaModel.value) return true;
    error.textContent = "Enter your Ollama server address and choose an installed model.";
    (ollamaUrl.value.trim() ? loadOllama : ollamaUrl).focus();
    return false;
  }
  if (id === "chatgpt") {
    if (settings.chatgptConnected && planModel.value && consent.checked) return true;
    error.textContent =
      "Connect a ChatGPT account, select a model, and allow background summaries.";
    return false;
  }
  if (!chosenModel() || (provider.value !== settings.provider && !key.value.trim())) {
    error.textContent = "Enter the provider’s model ID and API key.";
    (chosenModel() ? key : modelChoice.value === customModel ? model : modelChoice).focus();
    return false;
  }
  return true;
}

form.onsubmit = async (event) => {
  event.preventDefault();
  if (!pendingCheck && mode() === "hosted" && selectedProvider() !== "chatgpt" && key.value.trim())
    checkApiModels();
  if (pendingCheck) await pendingCheck;
  if (saving) return;
  error.textContent = "";
  if (!validSummary()) {
    if (!settings.configured && page === 1) {
      show(0);
      validSummary();
    }
    return;
  }
  if (!settings.configured && page === 0) {
    show(1);
    element("#title").focus();
    return;
  }
  if (
    speech.value === "elevenlabs" &&
    settings.speech !== "elevenlabs" &&
    !speechKey.value.trim()
  ) {
    error.textContent = "Enter an ElevenLabs speech-to-text key.";
    speechKey.focus();
    return;
  }
  saving = true;
  submit.disabled = true;
  back.disabled = true;
  try {
    await request(settings.configured ? "/api/summary-settings" : "/api/setup", {
      provider: selectedProvider(),
      model:
        selectedProvider() === "local"
          ? localModel.value
          : selectedProvider() === "ollama"
            ? ollamaModel.value
            : selectedProvider() === "chatgpt"
              ? planModel.value
              : chosenModel(),
      ollamaUrl: selectedProvider() === "ollama" ? ollamaUrl.value.trim() : "",
      key: mode() === "hosted" ? key.value.trim() : "",
      speech: speech.value,
      speechKey: speechKey.value.trim(),
      backgroundConsent: selectedProvider() === "chatgpt" && consent.checked,
      planAccount: selectedProvider() === "chatgpt" ? settings.chatgptAccount : "",
    });
    location.replace("/");
  } catch (e) {
    error.textContent = errorMessage(e);
  } finally {
    saving = false;
    submit.disabled = false;
    back.disabled = false;
  }
};
await load();
if (!form.hidden && sessionStorage.getItem("amarre.plan.return")) {
  sessionStorage.removeItem("amarre.plan.return");
  for (const radio of modes) radio.checked = radio.value === "hosted";
  provider.value = "chatgpt";
  providerFields();
}
