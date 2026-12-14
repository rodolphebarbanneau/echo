import type { Metadata } from "next";
import { downloadPage } from "../../downloads";
import { SiteFooter } from "../SiteFooter";
import { Installers } from "./Installers";
import "./download.css";

export const metadata: Metadata = {
  title: "Download Echo",
  description:
    "Get Echo Desktop for macOS, Windows or Linux, find your installer and verify the download.",
  alternates: { canonical: downloadPage },
};

export default function DownloadPage() {
  return (
    <>
      <main className="downloads">
        <div className="container">
          <header className="download-heading">
            <img src="/brand/echo-app-icon.svg" alt="" width={64} height={64} />
            <h1>Download Echo</h1>
          </header>
          <Installers />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
