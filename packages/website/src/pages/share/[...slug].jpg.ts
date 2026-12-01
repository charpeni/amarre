import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import type { GetStaticPaths, InferGetStaticPropsType } from "astro";
import { fileURLToPath } from "node:url";
import { source } from "../../lib/source";

export const getStaticPaths = (() => [
  { params: { slug: "home" }, props: { title: null } },
  ...source.getPages().map((page) => ({
    params: { slug: page.slugs.join("/") },
    props: { title: page.data.title },
  })),
]) satisfies GetStaticPaths;

const asset = (name: string) => fileURLToPath(import.meta.resolve(`@amarre/webapp/assets/${name}`));
GlobalFonts.registerFromPath(asset("spectral-latin-400-normal.woff2"), "Amarre Spectral");
GlobalFonts.registerFromPath(asset("source-sans-3-latin-wght-normal.woff2"), "Amarre Sans");
const artwork = Promise.all([loadImage(asset("water-garden.webp")), loadImage(asset("mark.svg"))]);

export async function GET({ props }: { props: InferGetStaticPropsType<typeof getStaticPaths> }) {
  const [garden, mark] = await artwork;
  const canvas = createCanvas(1200, 630);
  const ctx = canvas.getContext("2d");
  const height = (canvas.width * garden.height) / garden.width;
  ctx.drawImage(garden, 0, canvas.height - height, canvas.width, height);
  const fade = ctx.createLinearGradient(0, 0, 1060, 0);
  fade.addColorStop(0, "#f4f5f6");
  fade.addColorStop(0.36, "rgba(244,245,246,0.98)");
  fade.addColorStop(0.62, "rgba(244,245,246,0.85)");
  fade.addColorStop(1, "rgba(244,245,246,0)");
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#202b30";
  ctx.drawImage(mark, 72, 62, 48, 48);
  ctx.font = '44px "Amarre Spectral"';
  ctx.fillText("Amarre", 132, 101);
  if (props.title) {
    const wordmarkEnd = 132 + ctx.measureText("Amarre").width;
    ctx.font = '32px "Amarre Sans"';
    ctx.fillText("/ Docs", wordmarkEnd + 17, 99);
  }

  const fontSize = props.title ? 72 : 84;
  ctx.font = `${fontSize}px "Amarre Spectral"`;
  const lines: string[] = [];
  if (props.title) {
    let line = "";
    for (const word of props.title.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > 730) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  } else {
    lines.push("Save a post.", "Find the idea later.");
  }
  const leading = fontSize * 1.08;
  const firstBaseline = 364 - ((lines.length - 1) * leading) / 2;
  lines.forEach((line, index) => ctx.fillText(line, 72, firstBaseline + index * leading));

  return new Response(new Uint8Array(await canvas.encode("jpeg", 87)), {
    headers: { "Content-Type": "image/jpeg" },
  });
}
