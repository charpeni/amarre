import { AppError, requestText } from "./core.js";

// Order reflects the short extraction and classification task. Saved custom IDs take precedence.
export const suggestions = {
  openai: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"],
  anthropic: ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"],
  xai: ["grok-4.3", "grok-4.6", "grok-4.7"],
  "opencode-go": ["gpt-6-luna-decision", "gemini-decision-1", "jev-1.14"],
  glm: ["glm-5.3-flash", "glm-5.3-flashx", "glm-5.3"],
  chatgpt: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"],
  ollama: ["qwen3:4b", "qwen2.5:7b", "qwen3:8b"],
};

export const defaults = Object.fromEntries(
  Object.entries(suggestions).map(([provider, ids]) => [provider, ids[0]]),
);

const catalogs = {
  openai: "https://api.openai.com/v1/models",
  anthropic: "https://api.anthropic.com/v1/models?limit=1000",
  xai: "https://api.x.ai/v1/models",
  "opencode-go": "https://opencode.ai/inference/go/v1/models",
  glm: "https://api.z.ai/api/paas/v4/models",
};

export const modelId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

type ApiProvider = keyof typeof catalogs;

export function apiProvider(value: unknown): value is ApiProvider {
  return typeof value === "string" && Object.hasOwn(catalogs, value);
}

function suitable(provider: ApiProvider, id: string, type: unknown) {
  switch (provider) {
    case "opencode-go":
      return type === "decision";
    case "anthropic":
      return id.startsWith("claude-");
    case "openai":
      return (
        /^(?:gpt-|o[1-9](?:-|$)|ft:gpt-)/i.test(id) &&
        !/(audio|transcrib|tts|image|realtime|search|deep-research|codex|decision|live|instruct|chat-latest|computer-use)/i.test(
          id,
        )
      );
    case "xai":
      return id.startsWith("grok-") && !/(imagine|voice|tts|video|multi-agent|build-)/i.test(id);
    case "glm":
      return (
        id.toLowerCase().startsWith("glm-") &&
        !/(image|voice|video|embedding|realtime|asr|tts)/i.test(id)
      );
  }
}

export async function fetchCatalog(provider: ApiProvider, key: string) {
  const url = catalogs[provider];
  const headers: Record<string, string> = {};
  if (provider === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (provider !== "opencode-go") headers.authorization = "Bearer " + key;
  try {
    // Go publishes the same catalog to everyone. Only its authenticated usage endpoint checks the key.
    if (provider === "opencode-go" && key) {
      await requestText(
        "https://opencode.ai/inference/go/v1/usage",
        { headers: { authorization: "Bearer " + key } },
        131072,
        12000,
      );
    }
    const raw = JSON.parse(await requestText(url, { headers }, 2_000_000, 12000));
    if (!Array.isArray(raw.data)) throw new Error();
    const ids = new Set<string>();
    for (const row of raw.data) {
      if (
        typeof row?.id !== "string" ||
        !modelId.test(row.id) ||
        !suitable(provider, row.id, row.type)
      )
        continue;
      ids.add(row.id);
    }
    const models = [...ids].sort();
    // A versioned Claude model can be the only ID listed for the preferred alias.
    const ranked = suggestions[provider].flatMap((id) => {
      const exact = models.find((m) => m.toLowerCase() === id.toLowerCase());
      if (exact) return [exact];
      const dated =
        provider === "anthropic" &&
        models.findLast((m) => m.startsWith(id + "-") && /^\d{8}$/.test(m.slice(id.length + 1)));
      return dated ? [dated] : [];
    });
    return {
      models: [...new Set([...ranked, ...models])],
      recommended: ranked[0] ?? null,
      keyChecked: Boolean(key),
    };
  } catch (error) {
    if (error instanceof AppError && error.status === 401)
      throw new AppError("The provider rejected this API key. Check the key and try again.", 422);
    if (error instanceof AppError && error.status === 403)
      throw new AppError(
        provider === "opencode-go"
          ? "This key does not have access to OpenCode Go. Check its subscription."
          : "The provider denied access. Check the key’s model-list permissions or enter a custom model ID.",
        provider === "opencode-go" ? 422 : 403,
      );
    throw new AppError("The model list is unavailable. Try again or enter a custom model ID.", 502);
  }
}
