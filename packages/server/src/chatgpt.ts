import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createLocalJWKSet, jwtVerify } from "jose";
import {
  AppError,
  Serial,
  hash,
  equal,
  readJson,
  writeJson,
  requestText,
  type JsonObject,
} from "./core.js";

const auth = "https://auth.openai.com",
  resource = "https://api.openai.com/v1",
  callback = "http://127.0.0.1:1455/auth/callback",
  scope = "chatgpt.tokens.use.direct";
const nonce = () => randomBytes(40).toString("base64url");

type Account = {
  subject: string;
  email: string;
  refresh_token?: string;
  access_token?: string;
  id_token?: string;
  scope?: string;
  expires?: number;
};

type Store = { active: string; profiles: Record<string, Account> };

async function exchange(fields: Record<string, string>) {
  return JSON.parse(
    await requestText(
      auth + "/api/accounts/oauth/token",
      { method: "POST", body: new URLSearchParams({ ...fields, resource }) },
      1048576,
      25000,
    ),
  );
}

export function responseText(reply: JsonObject) {
  for (const item of reply.output ?? [])
    for (const part of item.content ?? [])
      if (part.type === "output_text") return JSON.parse(part.text);
  throw new AppError("The provider returned an incomplete field note.");
}

export class ChatGPT {
  private file: string;
  private host: string;
  private lock = new Serial();
  private attempt?: {
    state: string;
    client: string;
    verifier: string;
    nonce: string;
    session: string;
    until: number;
  };

  constructor(directory: string) {
    this.file = join(directory, "chatgpt-account.json");
    this.host = join(directory, "chatgpt-host.json");
  }

  private accounts() {
    return readJson<Store>(this.file, { active: "", profiles: {} });
  }

  status() {
    const { active, profiles } = this.accounts();
    return {
      chatgptConnected: !!active,
      chatgptAccount: active,
      chatgptAccounts: Object.entries(profiles).map(([id, p]) => ({
        id,
        label: (p.email || "ChatGPT account") + " · " + id.slice(-8),
      })),
    };
  }

  start(account: unknown, session: string) {
    const store = this.accounts();
    if (typeof account !== "string" || (account && !Object.hasOwn(store.profiles, account)))
      throw new AppError("Choose a saved ChatGPT account or add one.");
    const client = account || "dynamic_agent_client";
    const a = (this.attempt = {
      state: nonce(),
      verifier: nonce(),
      nonce: nonce(),
      session,
      client,
      until: Date.now() + 600000,
    });
    let host = readJson<{ id: string } | null>(this.host, null);
    if (!host) {
      host = { id: "urn:uuid:" + randomUUID() };
      writeJson(this.host, host);
    }
    const params = new URLSearchParams({
      response_type: "code",
      client_id: client,
      redirect_uri: callback,
      state: a.state,
      nonce: a.nonce,
      scope: "openid profile email offline_access resource.invoke " + scope,
      resource,
      ext_agent_host_id: host.id,
      code_challenge_method: "S256",
      code_challenge: hash(a.verifier).toString("base64url"),
    });
    const hint = store.profiles[account]?.id_token;
    if (hint) params.set("id_token_hint", hint);
    if (!account) params.set("agent_name_hint", "Amarre");
    return { url: auth + "/api/accounts/authorize?" + params, state: a.state };
  }

  finish(query: URLSearchParams, paired: (s: string) => boolean | Promise<boolean>) {
    return this.lock.run(async () => {
      const a = this.attempt;
      if (!a || !equal(query.get("state"), a.state))
        throw new AppError("Start ChatGPT sign-in from Amarre.");
      const code = query.get("code");
      const authorized = await paired(a.session);
      if (this.attempt !== a) throw new AppError("Start ChatGPT sign-in from Amarre.");
      this.attempt = undefined;
      if (!code || query.has("error") || a.until < Date.now() || !authorized)
        throw new AppError("Sign-in expired or was cancelled. Start again in Amarre.");
      const client = query.get("client_id") ?? a.client;
      if (
        !client ||
        ["__proto__", "constructor", "prototype", "dynamic_agent_client"].includes(client) ||
        (a.client !== "dynamic_agent_client" && a.client !== client)
      )
        throw new AppError("The account registration did not match.");
      try {
        const t = await exchange({
          grant_type: "authorization_code",
          client_id: client,
          code,
          code_verifier: a.verifier,
          redirect_uri: callback,
        });
        const keys = JSON.parse(
          await requestText(auth + "/.well-known/jwks.json", {}, 1048576, 15000),
        );
        const { payload: p } = await jwtVerify(t.id_token, createLocalJWKSet(keys), {
          algorithms: ["RS256"],
          issuer: auth,
          audience: client,
          requiredClaims: ["sub", "exp", "iat", "aud", "iss", "nonce"],
        });
        const store = this.accounts();
        const old = Object.hasOwn(store.profiles, client) ? store.profiles[client] : undefined;
        if (
          !equal(p.nonce, a.nonce) ||
          typeof p.sub !== "string" ||
          !p.sub ||
          typeof p.iat !== "number" ||
          p.iat > Date.now() / 1000 ||
          (old?.subject && old.subject !== p.sub) ||
          !t.scope.split(" ").includes(scope) ||
          !t.refresh_token ||
          !t.access_token ||
          !Number.isFinite(Number(t.expires_in)) ||
          !(await paired(a.session))
        )
          throw Error();
        store.profiles[client] = {
          access_token: t.access_token,
          refresh_token: t.refresh_token,
          id_token: t.id_token,
          scope: t.scope,
          subject: p.sub,
          email: typeof p.email === "string" ? p.email : "",
          expires: Date.now() / 1000 + Number(t.expires_in),
        };
        store.active = client;
        writeJson(this.file, store);
      } catch {
        throw new AppError(
          "ChatGPT could not verify the account and its plan permission. Reconnect and grant plan access.",
        );
      }
    });
  }

  private access(expected?: string) {
    return this.lock.run(async () => {
      const store = this.accounts();
      const client = store.active;
      const a = store.profiles[client];
      if (!client || !a?.access_token)
        throw new AppError("Connect your ChatGPT account in Summary settings.");
      if (expected !== undefined && expected !== client)
        throw new AppError("Confirm background summaries for this account in Summary settings.");
      if ((a.expires ?? 0) < Date.now() / 1000 + 60)
        try {
          const t = await exchange({
            grant_type: "refresh_token",
            refresh_token: a.refresh_token!,
            client_id: client,
          });
          if (
            !(t.scope ?? a.scope).split(" ").includes(scope) ||
            !t.access_token ||
            !Number.isFinite(Number(t.expires_in))
          )
            throw Error();
          for (const k of ["access_token", "refresh_token", "id_token", "scope"] as const)
            if (t[k]) a[k] = t[k];
          a.expires = Date.now() / 1000 + Number(t.expires_in);
          writeJson(this.file, store);
        } catch {
          throw new AppError("Reconnect your ChatGPT account in Summary settings.");
        }
      return a.access_token;
    });
  }

  async models() {
    const token = await this.access();
    try {
      const data = JSON.parse(
        await requestText(
          resource + "/models",
          { headers: { authorization: "Bearer " + token } },
          1048576,
          25000,
        ),
      );
      return data.models
        .filter((m: JsonObject) => m.visibility === "list" && typeof m.slug === "string")
        .map((m: JsonObject) => ({ id: m.slug, name: m.display_name || m.slug }));
    } catch {
      throw new AppError("Could not load models for this ChatGPT account.");
    }
  }

  disconnect() {
    return this.lock.run(async () => {
      this.attempt = undefined;
      const store = this.accounts();
      const client = store.active;
      if (!client) return true;
      const a = store.profiles[client];
      store.profiles[client] = { subject: a.subject, email: a.email };
      store.active = "";
      writeJson(this.file, store);
      try {
        await requestText(
          auth + "/api/accounts/oauth/revoke",
          {
            method: "POST",
            body: new URLSearchParams({
              token: a.refresh_token!,
              token_type_hint: "refresh_token",
              client_id: client,
            }),
          },
          1048576,
          20000,
        );
        return true;
      } catch {
        return false;
      }
    });
  }

  async summary(
    model: string,
    instructions: string,
    source: string,
    schema: JsonObject,
    client: string,
    checkSettings: () => void,
  ) {
    const token = await this.access(client);
    checkSettings();
    try {
      const stream = await requestText(
        resource + "/responses",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token,
            accept: "text/event-stream",
          },
          body: JSON.stringify({
            model,
            store: false,
            stream: true,
            instructions,
            input: [{ role: "user", content: source }],
            text: { format: { type: "json_schema", name: "field_note", schema, strict: true } },
          }),
        },
        2000000,
        75000,
      );
      for (const line of stream.split("\n"))
        if (line.startsWith("data:") && line.slice(5).trim() !== "[DONE]") {
          const e = JSON.parse(line.slice(5));
          if (e.type === "response.completed") return responseText(e.response);
        }
    } catch {
      /* Provider responses can contain private source text. */
    }
    throw new AppError("ChatGPT did not complete the summary. Check the model and plan allowance.");
  }
}
