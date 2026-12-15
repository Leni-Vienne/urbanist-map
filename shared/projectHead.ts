const start = "<!--project-head:start-->";
const end = "<!--project-head:end-->";

export function replaceProjectHead(shell: string, tags: string): string | null {
  const from = shell.indexOf(start);
  const to = shell.indexOf(end);
  if (
    from === -1 ||
    to < from ||
    from !== shell.lastIndexOf(start) ||
    to !== shell.lastIndexOf(end)
  ) {
    return null;
  }
  return shell.slice(0, from) + tags + shell.slice(to + end.length);
}
