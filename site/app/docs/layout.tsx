import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { source } from "@/lib/source";
import "./docs.css";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <RootProvider
      theme={{ forcedTheme: "dark", enableSystem: false }}
      search={{ options: { type: "static", api: "/search.json" } }}
    >
      <DocsLayout
        tree={source.getPageTree()}
        nav={{ title: "Documentation", url: "/docs/" }}
        themeSwitch={{ enabled: false }}
      >
        {children}
      </DocsLayout>
    </RootProvider>
  );
}
