import { source } from "@/lib/source";
import { downloadPage } from "../downloads";
export const dynamic = "force-static";
export default function sitemap() {
  return ["/", downloadPage, ...source.getPages().map((page) => page.url + "/")].map((path) => ({
    url: "https://echo.brbnn.com" + path,
  }));
}
