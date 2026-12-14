import { QrCodeIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../t3";
import { readPairingQr } from "./pairingQr";

type QrDetector = new (options: { formats: string[] }) => {
  detect(image: ImageBitmap): Promise<readonly { readonly rawValue: string }[]>;
};

export function PairingQrInput({
  disabled,
  onPair,
}: {
  readonly disabled: boolean;
  readonly onPair: (url: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState(false);
  const Detector = (window as Window & { BarcodeDetector?: QrDetector }).BarcodeDetector;
  if (!Detector || typeof createImageBitmap !== "function") return null;

  async function read(file: File, detector: QrDetector) {
    setError(false);
    setScanning(true);
    let image: ImageBitmap | undefined;
    try {
      if (file.size > 12 * 1024 * 1024) {
        setError(true);
        return;
      }
      image = await createImageBitmap(file);
      const link = readPairingQr(await new detector({ formats: ["qr_code"] }).detect(image));
      if (!input.current || input.current.disabled) return;
      if (link) onPair(link);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      image?.close();
      setScanning(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="file"
        hidden
        ref={input}
        accept="image/png,image/jpeg,image/webp"
        capture="environment"
        disabled={disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void read(file, Detector);
        }}
      />
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={disabled || scanning}
        onClick={() => input.current?.click()}
      >
        <QrCodeIcon /> {scanning ? "Reading…" : "Scan QR code"}
      </Button>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          Choose a photo of one pairing code under 12 MB or paste the link in Host.
        </span>
      )}
    </div>
  );
}
