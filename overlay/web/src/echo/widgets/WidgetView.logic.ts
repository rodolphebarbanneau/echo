type WidgetFiles = Readonly<Record<string, string>>;

/** Saving replaces the whole widget directory. Only carry locally edited files
 * across a builder commit, never stale copies of its other files. */
export function mergeWidgetFiles(
  previous: WidgetFiles,
  draft: WidgetFiles,
  incoming: WidgetFiles,
  unresolved: ReadonlyArray<string>,
): { files: Record<string, string>; conflicts: string[] } {
  const files = { ...incoming };
  const conflicts: string[] = [];
  for (const [name, content] of Object.entries(draft)) {
    if (content === previous[name] || content === incoming[name]) continue;
    files[name] = content;
    if (incoming[name] !== previous[name] || unresolved.includes(name)) {
      conflicts.push(name);
    }
  }
  return { files, conflicts };
}

export function selectWidgetSourceFile(files: WidgetFiles, activeFile: string): string {
  if (Object.hasOwn(files, activeFile)) return activeFile;
  const names = Object.keys(files);
  return (
    names.find((name) => /^index\.tsx?$/u.test(name)) ??
    names.find((name) => /^widget\.tsx?$/u.test(name)) ??
    names.find((name) => name.startsWith("index.") || name.startsWith("widget.")) ??
    names[0] ??
    "index.ts"
  );
}
