import { BookOpen } from "lucide-react";
import { downloadPage } from "../downloads";
import { repository } from "../lib/releases";
import { EchoBrand } from "./EchoBrand";
import "./footer.css";

export function SiteFooter() {
  return (
    <footer className="site-footer container">
      <EchoBrand />
      <nav aria-label="Footer">
        <a href="/docs/">
          <BookOpen size={14} />
          Documentation
        </a>
        <a href={downloadPage}>Downloads</a>
        <a href={repository}>Source</a>
        <a href={repository + "/issues"}>Issues</a>
        <a href={repository + "/releases"}>Releases</a>
        <a href={repository + "/blob/main/CHANGELOG.md"}>Changelog</a>
        <a href={repository + "/blob/main/LICENSE"}>License</a>
      </nav>
    </footer>
  );
}
