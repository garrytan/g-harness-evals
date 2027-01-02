/**
 * The names of connected tools in OpenRouter's Responses answers, in the form Muse Code accepts.
 *
 * Muse Code sends its tools in groups ("namespace"): its own in `muse`, a connected MCP server's in `mcp__<server>`.
 * OpenRouter answers a call with `name: "trip"` and, beside it, `namespace: "mcp__<server>"`. Muse Code 1.5.5 doesn't
 * read `namespace`: it looks for `trip` among its own tools and refuses the call ("unknown tool"), so no connected tool
 * ever runs. It runs `mcp__<server>.trip`, which is also how it writes the call in its next request. This puts the two
 * parts together, also in the event that ends a call's arguments, which repeats the short name without `namespace`: Muse
 * Code rejects a stream whose names differ. Its own tools already work and stay byte for byte as they came.
 */
type Json = Record<string, any>;

function join(item: Json | null | undefined, joined?: Map<string, string>): boolean {
  if (item?.type !== 'function_call' || typeof item.name !== 'string' || typeof item.namespace !== 'string') return false;
  if (!item.namespace || item.namespace === 'muse' || item.name.startsWith(item.namespace)) return false;
  item.name = `${item.namespace}.${item.name}`;
  if (joined && typeof item.id === 'string') joined.set(item.id, item.name);
  return true;
}

function joinAll(answer: Json | null | undefined, joined?: Map<string, string>): boolean {
  const known = typeof answer?.name === 'string' ? joined?.get(answer.item_id) : undefined;
  if (known) { answer!.name = known; return true; }
  const items: Json[] = [answer?.item, ...[answer?.output, answer?.response?.output].flatMap((o) => Array.isArray(o) ? o : [])];
  return items.map((i) => join(i, joined)).some(Boolean);
}

/** A whole JSON answer; text that isn't JSON, or has no such call, comes back unchanged. */
export function museToolNames(text: string, joined?: Map<string, string>): string {
  if (!text.includes('"namespace"') && !(joined?.size && text.includes('"item_id"'))) return text;
  try {
    const answer = JSON.parse(text) as Json;
    return joinAll(answer, joined) ? JSON.stringify(answer) : text;
  } catch { return text; }
}

/** An event stream, line by line as it arrives. */
export function museToolNameEvents(upstream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const joined = new Map<string, string>();
  const line = (l: string) => l.startsWith('data: {') ? 'data: ' + museToolNames(l.slice(6), joined) : l;
  let rest = '';
  return upstream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop()!;
      if (lines.length) controller.enqueue(encoder.encode(lines.map(line).join('\n') + '\n'));
    },
    flush(controller) {
      rest += decoder.decode();
      if (rest) controller.enqueue(encoder.encode(line(rest)));
    },
  }));
}
