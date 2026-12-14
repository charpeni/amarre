import { apiProvider, defaults, fetchCatalog, modelId, suggestions } from "./catalog.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AppError, Serial, readJson, writeJson, requestText, type JsonObject } from "./core.js";
import { ChatGPT, responseText } from "./chatgpt.js";
import { Models, localModel, localChoices } from "./models.js";
import { ollamaUrl, checkModel, ollamaSummary } from "./ollama.js";

export const labels = {
  local: "Local",
  ollama: "Local Ollama",
  openai: "OpenAI",
  xai: "Grok (xAI)",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT plan",
  "opencode-go": "OpenCode Go",
  glm: "Z.ai GLM",
} as const;

type Provider = keyof typeof labels;

export interface Config {
  provider: Provider;
  model: string;
  key: string;
  speech: "off" | "whisper" | "elevenlabs";
  speech_key: string;
  background_consent: boolean;
  plan_account: string;
  ollama_url: string;
}

const initial: Config = {
  provider: "local",
  model: "",
  key: "",
  speech: "off",
  speech_key: "",
  background_consent: false,
  plan_account: "",
  ollama_url: "",
};

function publicConfig(c: Config) {
  return {
    provider: c.provider,
    model: c.model,
    defaults,
    suggestions,
    localChoices,
    speech: c.speech,
    backgroundConsent: c.background_consent,
    ollamaUrl: c.ollama_url,
  };
}

function credential(v: unknown) {
  if (typeof v !== "string" || !/^[!-~]{1,1024}$/.test(v))
    throw new AppError("Enter a key for the selected provider.");
  return v;
}

export class Settings {
  readonly path: string;
  readonly plan: ChatGPT;
  readonly models = new Models();
  private lock = new Serial();

  constructor(directory: string) {
    this.path = join(directory, "summary-provider.json");
    this.plan = new ChatGPT(directory);
  }

  configured() {
    return existsSync(this.path);
  }

  current(): Config {
    const saved = readJson<Partial<Config> | null>(this.path, null);
    return saved ? { ...initial, speech: "whisper", ...saved } : { ...initial };
  }

  status() {
    const c = this.current(),
      p = this.plan.status();
    return {
      ...publicConfig(c),
      ...p,
      configured: this.configured(),
      localModels: this.models.status(),
      backgroundConsent: c.background_consent && c.plan_account === p.chatgptAccount,
    };
  }

  catalog(data: JsonObject) {
    const provider = data.provider;
    if (!apiProvider(provider)) throw new AppError("Choose an API provider.");
    const saved = this.current();
    const supplied = data.key || (provider === saved.provider ? saved.key : "");
    const key = !supplied && provider === "opencode-go" ? "" : credential(supplied);
    return fetchCatalog(provider, key);
  }

  save(data: JsonObject, first = false) {
    return this.lock.run(async () => {
      if (first && this.configured())
        throw new AppError("Setup was completed on another device. Reload to open Amarre.", 409);
      if (typeof data.provider !== "string" || !Object.hasOwn(labels, data.provider))
        throw new AppError("Choose a summary provider.");
      const previous = this.current();
      const provider = data.provider as Provider;
      const c = { ...initial, provider };
      if (provider === "local")
        c.model = localModel(data.model || (previous.provider === "local" ? previous.model : ""));
      else if (provider === "ollama") {
        c.ollama_url = ollamaUrl(data.ollamaUrl);
        await checkModel(c.ollama_url, data.model);
        c.model = data.model;
      } else {
        c.model = data.model ?? defaults[provider];
        if (typeof c.model !== "string" || !modelId.test(c.model))
          throw new AppError("Choose a valid model.");
        if (provider === "chatgpt") {
          c.plan_account = this.plan.status().chatgptAccount;
          c.background_consent = data.backgroundConsent === true;
          if (!c.plan_account || c.plan_account !== data.planAccount || !c.background_consent)
            throw new AppError("Connect ChatGPT and allow summaries for new saves and retries.");
        } else c.key = credential(data.key || (previous.provider === provider ? previous.key : ""));
      }
      c.speech = data.speech ?? previous.speech;
      if (!["off", "whisper", "elevenlabs"].includes(c.speech))
        throw new AppError("Choose a transcription provider.");
      if (c.speech === "elevenlabs")
        c.speech_key = credential(data.speechKey || previous.speech_key);
      writeJson(this.path, c);
      return publicConfig(c);
    });
  }
}

async function post(url: string, headers: Record<string, string>, body: JsonObject) {
  try {
    return JSON.parse(
      await requestText(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
    );
  } catch (e) {
    if (e instanceof AppError) {
      if ([401, 403].includes(e.status))
        throw new AppError("Check the API key and its model permissions in Summary settings.");
      if (e.status === 429)
        throw new AppError("Check your provider quota or retry after the rate limit clears.");
      if ([400, 404, 422].includes(e.status))
        throw new AppError(
          "The provider rejected the request. Check the selected model in Summary settings.",
        );
    }
    throw new AppError(
      "The provider could not complete the request. Check the connection and retry.",
    );
  }
}

export async function providerSummary(
  c: Config,
  plan: ChatGPT,
  instructions: string,
  source: string,
  schema: JsonObject,
  checkSettings: () => void,
) {
  if (c.provider === "chatgpt") {
    if (!c.background_consent)
      throw new AppError("Allow background summaries in Summary settings.");
    return plan.summary(c.model, instructions, source, schema, c.plan_account, checkSettings);
  }
  if (c.provider === "ollama")
    return ollamaSummary(c.ollama_url, c.model, instructions, source, schema, checkSettings);
  const headers = { authorization: "Bearer " + c.key };
  const model = c.model;
  if (c.provider === "opencode-go") {
    const passages = source
      .split(/(?<=[.!?。！？])\s+|\n+/u)
      .map((s) => s.trim().slice(0, 600))
      .filter(
        (s) =>
          s &&
          !["Caption", "Post text", "Transcript", "On-screen text", "Your source text"].includes(s),
      )
      .slice(0, 32);
    if (!passages.length) throw new AppError("No readable passage was available.");
    const categories: string[] = schema.properties.category.enum;
    const questions: Record<
      string,
      { type: "choice"; instructions: string; criteria: Record<string, string> }
    > = {
      category: {
        type: "choice",
        instructions: schema.properties.category.description,
        criteria: Object.fromEntries(categories.map((value) => [value, value])),
      },
    };
    if (passages.length > 1)
      questions.passage = {
        type: "choice",
        instructions:
          "Which numbered passage best captures the main lesson as a self-contained quote?",
        criteria: Object.fromEntries(passages.map((_, i) => [String(i), "Passage " + i])),
      };
    const result = await post(
      "https://opencode.ai/inference/go/systemone/v1/systemone",
      { ...headers, "user-agent": "Amarre/1.0" },
      { model, state: passages.map((s, i) => i + ". " + s).join("\n"), questions },
    );
    const category = result.answers?.category?.choice;
    const index = passages.length === 1 ? "0" : result.answers?.passage?.choice;
    if (!categories.includes(category) || !passages.some((_, i) => String(i) === index))
      throw new AppError("OpenCode Go returned an incomplete classification.");
    const quote = passages[Number(index)];
    return {
      title: quote.slice(0, 100),
      summary: quote,
      category,
      concepts: [],
      takeaways: [quote],
      question: "How could you apply this idea?",
    };
  }
  if (c.provider === "glm") {
    const r = await post("https://api.z.ai/api/paas/v4/chat/completions", headers, {
      model,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: instructions + " Return JSON matching " + JSON.stringify(schema),
        },
        { role: "user", content: source },
      ],
    });
    for (const choice of r.choices ?? [])
      if (choice.finish_reason === "stop") return JSON.parse(choice.message.content);
  } else if (c.provider === "openai" || c.provider === "xai") {
    const r = await post(
      c.provider === "openai"
        ? "https://api.openai.com/v1/responses"
        : "https://api.x.ai/v1/responses",
      headers,
      {
        model,
        instructions,
        input: source,
        store: false,
        ...(model === "gpt-6-luna" || model === "grok-4.3"
          ? { reasoning: { effort: "none" } }
          : {}),
        max_output_tokens: 1200,
        text: { format: { type: "json_schema", name: "field_note", schema, strict: true } },
      },
    );
    if (r.status === "completed") return responseText(r);
  } else if (c.provider === "anthropic") {
    const jsonOutput = /^claude-(?:haiku|sonnet|opus|fable|mythos)-[5-9](?:-|$)/.test(model);
    const r = await post(
      "https://api.anthropic.com/v1/messages",
      { "x-api-key": c.key, "anthropic-version": "2023-06-01" },
      {
        model,
        max_tokens: 1200,
        system: instructions,
        messages: [{ role: "user", content: source }],
        ...(jsonOutput
          ? { output_config: { format: { type: "json_schema", schema } } }
          : {
              tools: [
                { name: "field_note", description: "Return the field note.", input_schema: schema },
              ],
              tool_choice: { type: "tool", name: "field_note" },
            }),
      },
    );
    if (jsonOutput && r.stop_reason === "end_turn") {
      const text = r.content?.find((part: JsonObject) => part.type === "text")?.text;
      if (typeof text === "string") return JSON.parse(text);
    }
    if (r.stop_reason === "tool_use")
      for (const part of r.content ?? [])
        if (part.type === "tool_use" && part.name === "field_note") return part.input;
  }
  throw new AppError(
    "The provider returned an incomplete field note. Retry or choose another model.",
  );
}
