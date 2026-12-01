import favicon from "@amarre/webapp/assets/favicon.svg?raw";

export function GET() {
  return new Response(favicon, { headers: { "Content-Type": "image/svg+xml" } });
}
