/** Redaction applied when a space's content is shared outside its members. */

const BUILTIN: [RegExp, string][] = [
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, '[redacted key]'],
  [/\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/g, '[redacted key]'],
  [/\batom(?:oa|rt)?_[A-Za-z0-9_-]{20,}\b/g, '[redacted key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted key]'],
  [/\b(?:bearer|token|api[_-]?key|secret|password)\s*[:=]\s*\S+/gi, '[redacted secret]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted email]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[redacted number]'],
];

const PHONE = /(?<![\w.])\+?\d[\d ().-]{8,}\d(?![\w.])/g;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function redactPhones(text: string): string {
  return text.replace(PHONE, (m) => (m.replace(/\D/g, '').length >= 9 && !DATE.test(m) ? '[redacted phone]' : m));
}

export interface RedactionRules {
  builtin: boolean;
  terms: string[];
}

export function redact(text: string, rules: RedactionRules): string {
  let out = text;
  if (rules.builtin) {
    for (const [re, label] of BUILTIN) out = out.replace(re, label);
    out = redactPhones(out);
  }
  for (const term of rules.terms) {
    if (!term) continue;
    const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(re, '[redacted]');
  }
  return out;
}

/** Deep-redacts every string in a JSON-like value, except keys that hold ATOM ids and links. */
export function redactDeep<T>(value: T, rules: RedactionRules): T {
  const SKIP = new Set(['link', 'space_id', 'id', 'reply_to', 'superseded_by', 'family_id', 'created_at', 'updated_at', 'retrieved_at', 'expires_at', 'status', 'validity', 'kind', 'priority', 'visibility', 'confidence', 'level']);
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return key && SKIP.has(key) ? v : redact(v, rules);
    if (Array.isArray(v)) return v.map((x) => walk(x, key === 'findings' || key === 'links' ? 'link' : undefined));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(value) as T;
}
