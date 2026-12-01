import { getCollection } from "astro:content";
import { toFumadocsSource } from "@fumadocs/astro/source";
import { loader } from "fumadocs-core/source";

const [pages, meta] = await Promise.all([getCollection("docs"), getCollection("meta")]);

export const source = loader({
  source: toFumadocsSource(pages, meta),
  baseUrl: "/",
  url: (slugs) => `/${slugs.join("/")}/`,
});
