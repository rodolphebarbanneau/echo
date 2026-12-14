"use client";

import { ExternalLink, X, ZoomIn, ZoomOut } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function ImageLink({
  src,
  label,
  className,
  children,
}: {
  src: string;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <a
        href={src}
        className={className}
        aria-label={"Open full image of " + label}
        onClick={(event) => {
          if (
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.altKey ||
            typeof HTMLDialogElement === "undefined" ||
            !HTMLDialogElement.prototype.showModal
          )
            return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      {open &&
        createPortal(
          <ImageViewer src={src} label={label} close={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

function showDialog(node: HTMLDialogElement | null) {
  if (node && !node.open) node.showModal();
}

function ImageViewer({ src, label, close }: { src: string; label: string; close: () => void }) {
  const [zoom, setZoom] = useState(false);
  return (
    <dialog
      className="viewer"
      ref={showDialog}
      onClose={close}
      aria-label={label}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <div className="viewer-toolbar">
        <span>{label}</span>
        <a href={src} aria-label="Open original file" target="_blank" rel="noopener noreferrer">
          <ExternalLink size={17} />
        </a>
        <button
          type="button"
          aria-label={zoom ? "Fit to window" : "Zoom in"}
          onClick={() => setZoom(!zoom)}
        >
          {zoom ? <ZoomOut size={18} /> : <ZoomIn size={18} />}
        </button>
        <form method="dialog">
          <button aria-label="Close preview">
            <X size={19} />
          </button>
        </form>
      </div>
      <div className="viewer-canvas" data-zoom={zoom} tabIndex={zoom ? 0 : -1}>
        <img src={src} alt={label} />
      </div>
    </dialog>
  );
}
