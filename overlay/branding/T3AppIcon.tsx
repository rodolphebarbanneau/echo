/**
 * Echo app icon replacing upstream's T3AppIcon (TRADEMARK.md compliance).
 */
export function T3AppIcon(props: { readonly className?: string }) {
  return <img src="/echo-app-icon.svg" alt="Echo" className={props.className} />;
}
