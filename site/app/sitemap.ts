import { source } from "@/lib/source";
export const dynamic = "force-static";
export default function sitemap() {
  return ["/", ...source.getPages().map((page) => page.url + "/")].map((path) => ({
    url: "https://echo.brbnn.com" + path,
  }));
}
