import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { ReactNode } from "react";
import { source } from "@/lib/source";
import "./docs.css";

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <RootProvider
      theme={{ defaultTheme: "dark", enableSystem: false }}
      search={{ options: { type: "static", api: "/search.json" } }}
    >
      <DocsLayout
        tree={source.getPageTree()}
        nav={{
          title: (
            <span className="echo-brand">
              <img width="23" height="23" src="/brand/echo-mark.svg" alt="" />
              Echo
            </span>
          ),
          url: "/",
        }}
        links={[
          { text: "Download", url: "/#download" },
          { text: "GitHub", url: "https://github.com/rodolphebarbanneau/echo", external: true },
        ]}
      >
        {children}
      </DocsLayout>
    </RootProvider>
  );
}
