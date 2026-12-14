import { createMDX } from "fumadocs-mdx/next";
import type { NextConfig } from "next";
import path from "node:path";

const config = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  experimental: { cpus: 3 },
  webpack(config: { resolve: { modules: string[] } }) {
    // The MDX files live one level above the isolated website dependency tree.
    config.resolve.modules.push(path.resolve("node_modules"));
    return config;
  },
} satisfies NextConfig;

export default createMDX({ macro: { include: ["lib/source.ts"] } })(config);
