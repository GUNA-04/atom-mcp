/** Rough token estimate shared by every model family: about four characters per token. */
export const estimateTokens = (value: unknown): number =>
  Math.ceil((typeof value === 'string' ? value : JSON.stringify(value)).length / 4);

/** Shortens text to its first sentence, at most `max` characters. */
export function brief(text: string, max = 120): string {
  const first = /^(.+?[.!?])(\s|$)/s.exec(text)?.[1] ?? text;
  const t = first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`;
  return t;
}

/**
 * Keeps the fixed part of a context, then adds list items in priority order until the token budget is spent.
 * Returns what was kept and how many items of each list were left out.
 */
export function fitToBudget<T extends Record<string, unknown>>(
  fixed: T,
  lists: { key: string; items: unknown[] }[],
  maxTokens: number | undefined,
): { context: T & Record<string, unknown[]>; omitted: Record<string, number>; tokens: number } {
  const context: Record<string, unknown> = { ...fixed };
  for (const l of lists) context[l.key] = [];
  const omitted: Record<string, number> = {};
  let used = estimateTokens(context);
  // Interleave lists so one long list cannot starve the others.
  const queues = lists.map((l) => ({ key: l.key, items: [...l.items] }));
  let progress = true;
  while (progress) {
    progress = false;
    for (const q of queues) {
      const item = q.items.shift();
      if (item === undefined) continue;
      progress = true;
      const cost = estimateTokens(item) + 1;
      if (maxTokens !== undefined && used + cost > maxTokens) {
        omitted[q.key] = (omitted[q.key] ?? 0) + 1 + q.items.length;
        q.items = [];
        continue;
      }
      (context[q.key] as unknown[]).push(item);
      used += cost;
    }
  }
  return { context: context as T & Record<string, unknown[]>, omitted, tokens: used };
}
