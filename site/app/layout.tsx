import "./global.css";
import { description, socialImage } from "../lib/brand";
import { EchoBrand } from "./EchoBrand";
import { GitHubStars } from "./GitHubStars";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  metadataBase: new URL("https://echo.brbnn.com"),
  title: { default: "Echo · Orchestrate your agents", template: "%s · Echo" },
  description,
  icons: { icon: "/brand/echo-tab-icon.svg", apple: "/apple-touch-icon.png" },
  openGraph: {
    siteName: "Echo",
    type: "website",
    images: [socialImage],
  },
  twitter: { card: "summary_large_image", images: [socialImage] },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        <header className="site-header">
          <div className="container">
            <EchoBrand />
            <nav aria-label="Main">
              <a className="wide" href="/#product">
                Product
              </a>
              <a className="wide" href="/#actions">
                Actions
              </a>
              <a className="wide" href="/#goals">
                Goals
              </a>
              <a href="/docs/">Docs</a>
              <GitHubStars />
            </nav>
          </div>
        </header>
        <div id="content">{children}</div>
      </body>
    </html>
  );
}
