import { getCollection } from "astro:content";
import { toFumadocsSource } from "@fumadocs/astro/source";
import { loader } from "fumadocs-core/source";

const [pages, meta] = await Promise.all([getCollection("docs"), getCollection("meta")]);

export const source = loader({
  source: toFumadocsSource(pages, meta),
  baseUrl: "/",
  // Fumadocs strips the trailing slash from its regular URL option. Use
  // Astro's directory URLs in both the navigation tree and the search index.
  plugins: [
    {
      name: "astro-directory-urls",
      config: (config) => ({ ...config, url: (slugs) => "/" + [...slugs, ""].join("/") }),
    },
  ],
});
