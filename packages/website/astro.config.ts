import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import fumadocs from "@fumadocs/astro";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  devToolbar: { enabled: false },
  site: process.env.AMARRE_SITE_URL?.trim() || "https://amarre.link",
  output: "static",
  redirects: { "/docs/iphone": "/docs/phone/" },
  integrations: [
    fumadocs({
      collections: { docs: { dir: "src/content/docs" } },
      components: "./src/components/mdx.tsx",
    }),
    sitemap(),
  ],
  // All public assets are imported by pages. Never serve or copy old release downloads.
  vite: {
    publicDir: false,
    server: {
      fs: {
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/*.{zip,tgz,gz,tar,bz2,xz,7z,rar}",
        ],
      },
    },
    plugins: [tailwindcss()],
  },
});
