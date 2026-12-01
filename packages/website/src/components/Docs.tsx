import type { ReactNode } from "react";
import { useFumadocsLoader, type SerializedPageTree } from "fumadocs-core/source/client";
import type { TOCItemType } from "fumadocs-core/toc";
import { RootProvider } from "fumadocs-ui/provider/astro";
import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { DocsPage, DocsTitle, DocsDescription } from "fumadocs-ui/layouts/docs/page";
import DocsSearch from "./DocsSearch";

interface Props {
  pathname: string;
  tree: SerializedPageTree;
  title: string;
  description?: string;
  toc: TOCItemType[];
  children?: ReactNode;
}

export default function Docs({ pathname, tree, title, description, toc, children }: Props) {
  const data = useFumadocsLoader({ tree });
  const brand = (
    <span className="amarre-wordmark">
      <span>
        Amarre <span className="docs-label">/ Docs</span>
      </span>
    </span>
  );
  return (
    <RootProvider pathname={pathname} search={{ SearchDialog: DocsSearch }}>
      <DocsLayout
        tree={data.tree}
        nav={{ title: brand, url: "/" }}
        githubUrl="https://github.com/charpeni/amarre"
      >
        <DocsPage toc={toc}>
          <DocsTitle id="_top">{title}</DocsTitle>
          <DocsDescription>{description}</DocsDescription>
          {children}
        </DocsPage>
      </DocsLayout>
    </RootProvider>
  );
}
