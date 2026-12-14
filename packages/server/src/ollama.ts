import dns from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import * as http from "node:http";
import * as https from "node:https";
import { AppError, object, type JsonObject } from "./core.js";

export function ollamaUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\?#]/.test(value))
    throw new AppError("Enter the HTTP or HTTPS address of your local Ollama server.");
  let u;
  try {
    u = new URL(value);
  } catch {
    throw new AppError("Enter the address of your local Ollama server.");
  }
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.pathname !== "/" ||
    u.port === "0" ||
    u.username ||
    u.password
  )
    throw new AppError("Use an Ollama server address without a path or credentials.");
  return u.origin;
}

const networks = new BlockList();
for (const [ip, bits] of [
  ["127.0.0.0", 8],
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
] as const)
  networks.addSubnet(ip, bits);
networks.addAddress("::1", "ipv6");
networks.addSubnet("fc00::", 7, "ipv6");

export function privateAddress(ip: string) {
  return (
    !ip.toLowerCase().startsWith("::ffff:") && networks.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4")
  );
}

async function request(
  server: unknown,
  path: string,
  body?: JsonObject,
  timeout = 10000,
  beforeSend?: () => void,
): Promise<JsonObject> {
  const url = new URL(ollamaUrl(server));
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  try {
    const addresses = await dns.lookup(hostname, { all: true });
    if (!addresses.length || addresses.some((a) => !privateAddress(a.address)))
      throw new AppError("Use an Ollama address on this server, your LAN or private VPN.");
    for (const [index, ip] of addresses.entries()) {
      let sent = false;
      try {
        return await new Promise<JsonObject>((resolve, reject) => {
          const req = (url.protocol === "https:" ? https : http).request(
            {
              hostname: ip.address,
              port: url.port || undefined,
              path,
              method: body ? "POST" : "GET",
              servername: isIP(hostname) ? undefined : hostname,
              agent: false,
              headers: { host: url.host, "content-type": "application/json" },
              signal: AbortSignal.timeout(timeout),
            },
            (res) => {
              if (res.statusCode !== 200) {
                res.destroy();
                return reject(
                  new AppError(
                    "Ollama rejected the request. Check the address and installed model.",
                  ),
                );
              }
              const chunks: Buffer[] = [];
              let size = 0;
              res.on("error", reject);
              res.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > 2000000) {
                  res.destroy(new AppError("Ollama returned too much data."));
                } else chunks.push(chunk);
              });
              res.on("end", () => {
                try {
                  const reply = JSON.parse(Buffer.concat(chunks).toString());
                  if (!object(reply)) throw Error();
                  resolve(reply);
                } catch {
                  reject(new AppError("Ollama returned an invalid response."));
                }
              });
            },
          );
          req.on("error", reject);
          if (body) {
            req.once("socket", (socket) => {
              const connectTimer = setTimeout(
                () => req.destroy(new Error("Connect timeout")),
                10000,
              );
              req.once("close", () => clearTimeout(connectTimer));
              socket.once(url.protocol === "https:" ? "secureConnect" : "connect", () => {
                clearTimeout(connectTimer);
                if (req.destroyed) return;
                try {
                  beforeSend?.();
                } catch (error) {
                  req.destroy();
                  reject(error);
                  return;
                }
                sent = true;
                req.end(JSON.stringify(body));
              });
            });
          } else req.end();
        });
      } catch (e) {
        if (e instanceof AppError || index === addresses.length - 1 || sent) throw e;
      }
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
  }
  throw new AppError("Could not reach the local Ollama server. Check its address and connection.");
}

function localName(name: unknown) {
  return (
    typeof name === "string" && /^[\w][\w.:/-]{0,199}$/.test(name) && !/(?:^|:|-)cloud$/i.test(name)
  );
}

export async function ollamaModels(url: unknown) {
  const list = (await request(url, "/api/tags")).models;
  if (!Array.isArray(list)) throw new AppError("The server did not return an Ollama model list.");
  return list
    .filter((m) => m && localName(m.name) && !m.remote_host && !m.remote_model)
    .map((m) => m.name);
}

export async function checkModel(url: string, model: unknown) {
  if (!localName(model)) throw new AppError("Choose an installed local Ollama model.");
  const info = await request(url, "/api/show", { model });
  if (
    info.remote_host ||
    info.remote_model ||
    !object(info.model_info) ||
    !Object.keys(info.model_info).length
  )
    throw new AppError("Choose a model with weights installed on your Ollama server.");
  if (info.capabilities && !info.capabilities.includes("completion"))
    throw new AppError("Choose an Ollama model that can generate text.");
}

export async function ollamaSummary(
  url: string,
  model: string,
  instructions: string,
  source: string,
  schema: JsonObject,
  checkSettings: () => void,
) {
  await checkModel(url, model);
  const reply = await request(
    url,
    "/api/chat",
    {
      model,
      think: false,
      stream: false,
      format: schema,
      messages: [
        { role: "system", content: instructions },
        { role: "user", content: source },
      ],
      options: { temperature: 0.1, num_predict: 600 },
    },
    900000,
    checkSettings,
  );
  if (reply.done && reply.done_reason !== "length") return JSON.parse(reply.message.content);
  throw new AppError("Ollama returned an incomplete field note.");
}
