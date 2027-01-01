import { privateData, privatePath } from "./workspace.ts";

export function preview(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (!text) return undefined;
  if (
    privateData.test(text) ||
    /"(?:password|token|api[_-]?key|authorization|secret)"\s*:/i.test(text)
  )
    return "[Possible credential omitted]";
  return text.length > 65536 ? text.slice(0, 65536) + "\n[Output truncated]" : text;
}

export function toolOutput(text: string | undefined) {
  return text
    ? { content: [{ type: "content" as const, content: { type: "text" as const, text } }] }
    : {};
}

// T3 reads unified patches from rawOutput for ACP v1, whose diff blocks require whole files.
export function fileUpdate(path: string, patch: string | undefined) {
  const text = privatePath.test(path) ? undefined : preview(patch);
  return {
    locations: [{ path }],
    ...(text ? { rawOutput: text, ...toolOutput(text) } : {}),
  };
}
