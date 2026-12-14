import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { decodeHTML } from "entities";
import { AppError, bytes, type JsonObject } from "./core.js";

const instagramHosts = new Set(["instagram.com", "www.instagram.com", "m.instagram.com"]);
const instagramPath = /^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{1,80})\/?$/;

export function identify(input: unknown) {
  const error = new AppError("Enter a link to an Instagram post or reel, or an X status.");
  if (typeof input !== "string" || input.length > 2500) throw error;
  let u;
  try {
    u = new URL(input.trim());
  } catch {
    throw error;
  }
  if (!["https:", "http:"].includes(u.protocol) || u.port || u.username || u.password) throw error;
  if (instagramHosts.has(u.hostname)) {
    if (/^\/share\/(?:(?:[pr]|reel)\/)?[\w-]{1,100}\/?$/.test(u.pathname)) {
      const url = "https://www.instagram.com" + u.pathname.replace(/\/$/, "") + "/";
      return { source: "share", code: "", url, identity: url };
    }
    const match = u.pathname.match(instagramPath);
    if (match) {
      const [, kind, code] = match;
      return {
        source: "Instagram",
        code,
        url: "https://www.instagram.com/" + (kind === "reels" ? "reel" : kind) + "/" + code + "/",
        identity: "Instagram/" + code,
      };
    }
  }
  if (/^(?:(?:www|mobile|m)\.)?(?:twitter|x)\.com$/.test(u.hostname)) {
    const match = u.pathname.match(
      /^\/([a-zA-Z0-9_]{1,30}|i\/web)\/status\/(\d{1,24})(?:\/(?:photo|video)\/\d+)?\/?$/,
    );
    if (match)
      return {
        source: "X",
        code: match[2],
        url: "https://x.com/" + match[1] + "/status/" + match[2],
        identity: "X/" + match[2],
      };
  }
  throw error;
}

export function mediaHost(u: URL) {
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    !u.port &&
    /(^|\.)(cdninstagram\.com|fbcdn\.net|twimg\.com)$/.test(u.hostname)
  );
}

export async function checkedFetch(initial: string, media = false) {
  if (!media) return fetchBody(initial, false, AbortSignal.timeout(8000));
  const controller = new AbortController();
  let timer: NodeJS.Timeout;

  function progress() {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 60000);
  }

  progress();
  try {
    return await fetchBody(initial, true, controller.signal, progress);
  } finally {
    clearTimeout(timer!);
  }
}

async function fetchBody(
  initial: string,
  media: boolean,
  signal: AbortSignal,
  progress?: () => void,
) {
  let u = new URL(initial);
  const first = u.hostname;
  for (let i = 0; i <= 5; i++) {
    const valid = media
      ? mediaHost(u)
      : u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.port &&
        (instagramHosts.has(first) ? instagramHosts.has(u.hostname) : u.hostname === first);
    if (!valid) throw new AppError("The platform redirected away from the public post.", 422);
    let r;
    try {
      r = await fetch(u, {
        redirect: "manual",
        headers: { "user-agent": "Amarre/1.0", "accept-language": "en" },
        signal,
      });
    } catch {
      throw new AppError("The local server could not reach the platform. Try again.", 502);
    }
    progress?.();
    if (r.ok)
      return {
        url: u.href,
        body: await bytes(r, media ? 80 * 1024 * 1024 : 4 * 1024 * 1024, progress),
      };
    await r.body?.cancel();
    if (r.status === 429)
      throw new AppError("The platform is limiting requests. Try again later.", 429);
    const location = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && location) {
      u = new URL(location, u);
      continue;
    }
    throw new AppError("The platform did not return a public post.", 422);
  }
  throw new AppError("Too many platform redirects.", 422);
}

export interface Asset {
  kind: "image" | "video";
  url: string;
  id?: string;
}

export interface Post {
  url: string;
  body: string;
  author: string;
  hasDescriptions: boolean;
  assets?: Asset[];
  video?: boolean;
  partialText?: boolean;
  warnings?: string[];
}

const clean = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

function result(
  url: string,
  caption: string,
  author: string,
  descriptions: unknown[],
  assets: Asset[],
  video: boolean,
  include: boolean,
): Post {
  const body = clean(caption);
  const alts = [
    ...new Set(
      descriptions
        .filter((v): v is string => typeof v === "string")
        .map(clean)
        .filter(
          (s) => s && s !== body && !/^(?:Instagram post (?:shared )?by @|Image$|Photo$)/i.test(s),
        ),
    ),
  ];
  const text = [body, ...alts.map((t) => "Image description: " + t)].filter(Boolean).join("\n\n");
  if (!text && !(include && assets.length))
    throw new AppError(
      "No public post text was available. You can add a takeaway or save the link.",
      422,
    );
  return {
    url,
    body: text,
    author,
    hasDescriptions: !!alts.length,
    ...(include ? { assets, video } : {}),
  };
}

function embed(html: string, platform: string) {
  const out = {
    caption: "",
    author: "",
    alt: [] as string[],
    meta: new Map<string, string>(),
    context: {} as JsonObject,
  };

  type Node = DefaultTreeAdapterTypes.Node;

  const pending: { node: Node; mode: string }[] = [{ node: parse(html), mode: "" }];
  while (pending.length) {
    const item = pending.pop()!;
    const node = item.node;
    let mode = item.mode;
    if ("value" in node) {
      if (mode === "text") out.caption += node.value;
      else if (mode === "author") out.author += node.value;
      else if (mode === "script" && platform === "Instagram") {
        const m = node.value.match(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/);
        if (m)
          try {
            out.context = JSON.parse(JSON.parse(m[1])) ?? {};
          } catch {
            /* Missing embed metadata. */
          }
      }
      continue;
    }
    if ("tagName" in node) {
      const a = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
      const classes = (a.class ?? "").split(/\s+/);
      if (node.tagName === "meta") out.meta.set(a.property, a.content);
      if (classes.includes("EmbeddedMediaImage") && a.alt) out.alt.push(a.alt);
      if (node.tagName === "script") mode = "script";
      else if (platform === "Instagram" && classes.includes("Caption")) mode = "text";
      else if (mode === "text" && classes.includes("CaptionUsername")) mode = "author";
      else if (mode === "text" && classes.some((c) => c.startsWith("CaptionComments")))
        mode = "skip";
      else if (
        platform === "X" &&
        node.tagName === "blockquote" &&
        classes.includes("twitter-tweet")
      )
        mode = "tweet";
      else if (mode === "tweet" && node.tagName === "p") mode = "text";
      if (mode === "text" && node.tagName === "br") out.caption += "\n";
    }
    if ("childNodes" in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        pending.push({ node: node.childNodes[i], mode });
  }
  return out;
}

async function instagram(code: string, url: string, include: boolean) {
  const page = embed((await checkedFetch(url + "embed/captioned/")).body.toString(), "Instagram");
  let { caption, author } = page;
  const descriptions: unknown[] = [];
  const assets: Asset[] = [];
  let video = url.includes("/reel/");
  const media = page.context.gql_data?.shortcode_media;
  if (media?.shortcode === code) {
    caption =
      media.edge_media_to_caption?.edges?.find((e: JsonObject) => e.node?.text?.trim())?.node
        .text ?? caption;
    author = media.owner?.username ?? author;
    const children: JsonObject[] =
      media.edge_sidecar_to_children?.edges?.map((e: JsonObject) => e.node) ?? [];
    descriptions.push(...children.map((n) => n?.accessibility_caption));
    if (!descriptions.some(Boolean)) descriptions.push(media.accessibility_caption);
    for (const n of children.length ? children : [media]) {
      video ||= !!n.is_video;
      const link = n.is_video ? n.video_url : n.display_url;
      if (typeof link === "string")
        assets.push({ kind: n.is_video ? "video" : "image", url: link, id: n.id ?? n.shortcode });
    }
  }
  descriptions.push(...page.alt);
  if (
    !(include && assets.length) &&
    !caption.trim() &&
    !descriptions.some(
      (t) => typeof t === "string" && t && !t.startsWith("Instagram post shared by @"),
    )
  ) {
    const post = embed((await checkedFetch(url)).body.toString(), "Instagram");
    try {
      if (identify(post.meta.get("og:url")).code === code) {
        const match = post.meta
          .get("og:description")
          ?.match(/\s[-–]\s([\w.]+)\s+on\s+[^:]{3,60}:\s*["“](.+)["”]\.?\s*$/s);
        if (match) [, author, caption] = match;
      }
    } catch {
      /* No matching metadata. */
    }
  }
  return result(url, caption, author.trim(), descriptions, assets, video, include);
}

async function xPost(code: string, url: string, include: boolean) {
  try {
    const data = JSON.parse(
      (
        await checkedFetch(
          "https://cdn.syndication.twimg.com/tweet-result?id=" + code + "&lang=en&token=0",
        )
      ).body.toString(),
    );
    if (data?.id_str === code && typeof data.text === "string") {
      let text = decodeHTML(data.text);
      for (const e of data.entities?.urls ?? [])
        if (e.url && e.expanded_url) text = text.replaceAll(e.url, e.expanded_url);
      const media: JsonObject[] = data.mediaDetails ?? data.extended_entities?.media ?? [];
      const assets: Asset[] = [];
      let video = false;
      for (const m of media) {
        if (m.url && text.endsWith(m.url)) text = text.slice(0, -m.url.length).trimEnd();
        if (m.type === "video" || m.type === "animated_gif") {
          video = true;
          const mp4 = m.video_info?.variants
            ?.filter((v: JsonObject) => v.content_type === "video/mp4" && v.url)
            .sort(
              (a: JsonObject, b: JsonObject) =>
                Math.abs((a.bitrate ?? 0) - 900000) - Math.abs((b.bitrate ?? 0) - 900000),
            )[0];
          if (mp4) assets.push({ kind: "video", url: mp4.url, id: m.id_str ?? m.media_key });
        } else if (m.media_url_https)
          assets.push({ kind: "image", url: m.media_url_https, id: m.id_str ?? m.media_key });
      }
      const post = result(
        url,
        data.note_tweet?.text || text,
        data.user?.screen_name ?? "",
        media.map((m) => m.ext_alt_text || m.alt_text),
        assets,
        video,
        include,
      );
      if (
        (data.note_tweet && !data.note_tweet.text) ||
        (data.truncated && !data.note_tweet?.text)
      ) {
        post.partialText = true;
        post.warnings = [
          "X provided an excerpt of this long post. The original may contain additional details.",
        ];
      }
      return post;
    }
  } catch (e) {
    if (e instanceof AppError && e.status === 429) throw e;
  }
  const data = JSON.parse(
    (
      await checkedFetch(
        "https://publish.twitter.com/oembed?omit_script=1&hide_thread=1&url=" +
          encodeURIComponent(url),
      )
    ).body.toString(),
  );
  if (typeof data?.html !== "string")
    throw new AppError("X did not return readable post text.", 422);
  const preview = result(
    url,
    embed(data.html, "X").caption,
    typeof data.author_url === "string"
      ? (data.author_url.match(
          /^https?:\/\/(?:www\.)?(?:twitter|x)\.com\/([\w]{1,30})\/?$/i,
        )?.[1] ?? "")
      : "",
    [],
    [],
    false,
    include,
  );
  return {
    ...preview,
    partialText: true,
    warnings: ["X returned a preview. Some text or media may be missing."],
  };
}

export async function readPost(raw: unknown, include = false): Promise<Post> {
  let post = identify(raw);
  if (post.source === "share") {
    const resolved = await checkedFetch(post.url);
    post = identify(resolved.url);
    if (post.source !== "Instagram")
      throw new AppError("Instagram did not resolve this share link.", 422);
  }
  return post.source === "Instagram"
    ? instagram(post.code, post.url, include)
    : xPost(post.code, post.url, include);
}
