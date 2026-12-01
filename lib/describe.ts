// How a tool call reads in a log line, shared by the live task runner and the Claude Code history reader.

export function short(v: unknown, n = 140): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function describeTool(name: string, input: Record<string, unknown>): string {
  const i = input || {};
  switch (name) {
    case "Bash":
      return `Running ${short(i.command, 160)}`;
    case "Read":
      return `Reading ${short(i.file_path)}`;
    case "Write":
      return `Writing ${short(i.file_path)}`;
    case "Edit":
    case "MultiEdit":
      return `Editing ${short(i.file_path)}`;
    case "Grep":
      return `Searching for ${short(i.pattern)}`;
    case "Glob":
      return `Finding ${short(i.pattern)}`;
    case "WebFetch":
      return `Fetching ${short(i.url)}`;
    case "WebSearch":
      return `Searching the web: ${short(i.query)}`;
    case "TodoWrite":
      return "Updating the plan";
    case "AskUserQuestion":
      return "Asking you a question";
    default:
      return `${name} ${short(i, 120)}`;
  }
}
