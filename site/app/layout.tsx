import "./global.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  metadataBase: new URL("https://echo.brbnn.com"),
  title: { default: "Echo · Orchestrate coding agents", template: "%s · Echo" },
  description:
    "Give coding agents a goal across projects and machines. Review the evidence, answer the decisions, and keep work moving.",
  icons: { icon: "/brand/echo-tab-icon.svg", apple: "/apple-touch-icon.png" },
  openGraph: {
    siteName: "Echo",
    type: "website",
    images: [
      {
        url: "/social.png",
        width: 1200,
        height: 630,
        alt: "Echo · Coordinate coding agents across projects and machines",
      },
    ],
  },
  twitter: { card: "summary_large_image", images: ["/social.png"] },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
