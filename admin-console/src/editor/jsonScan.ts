import type { Seg } from '../schema/model';

/** A text range [from, to). */
export interface Span {
  from: number;
  to: number;
}

/** Where a member or item sits in the text. `key` is set for object members. */
export interface Entry {
  path: Seg[];
  key?: Span;
  value?: Span;
}

/** What the cursor is on, for completion. */
export interface Context {
  /** `key`: a property name goes here; `value`: a value goes here; `none`: nothing to suggest. */
  kind: 'key' | 'value' | 'none';
  /** For `key` the object's path; for `value` the value's own path. */
  path: Seg[];
  /** Range a completion replaces: the token under the cursor, or the cursor itself. */
  from: number;
  to: number;
  /** Text of the token before the cursor (for strings: without the opening quote). */
  prefix: string;
  /** The cursor is inside a string token. */
  inString: boolean;
  /** A key token is already followed by ":" (only the name may be replaced). */
  followedByColon: boolean;
  /** Another member follows, so an inserted member needs a trailing comma. */
  memberFollows: boolean;
  /** The previous member is not followed by a comma yet (cursor after a value). */
  needsComma: boolean;
  /** Keys present in the object (key context), excluding the one being edited. */
  keys: string[];
}

export interface Scan {
  /** By path in Admin API notation ("plugins[0].config"); the root is "". */
  entries: Map<string, Entry>;
  /** String values by path, e.g. "plugins[0].name" -> "cors". */
  strings: Map<string, string>;
  context: Context | undefined;
}

/** "plugins[0].config" from ["plugins", 0, "config"] (the notation of server field errors). */
export function pathText(path: readonly Seg[]): string {
  let out = '';
  for (const s of path) {
    out = typeof s === 'number' ? `${out}[${s}]` : out === '' ? s : `${out}.${s}`;
  }
  return out;
}

interface KeyRef {
  name: string;
  from: number;
}

interface Frame {
  type: 'obj' | 'arr';
  path: Seg[];
  start: number;
  state: 'key' | 'colon' | 'value' | 'after';
  key: string | undefined;
  index: number;
  keys: KeyRef[];
}

const LITERAL = /[-+0-9A-Za-z_.]/;

function unquote(raw: string): string {
  try {
    const v: unknown = JSON.parse(raw);
    return typeof v === 'string' ? v : raw.slice(1, -1);
  } catch {
    // An unterminated or malformed string while typing: use its raw text.
    return raw.replace(/^"/, '').replace(/"$/, '');
  }
}

function nextNonSpace(text: string, i: number): string | undefined {
  let j = i;
  while (j < text.length && /\s/.test(text.charAt(j))) {
    j++;
  }
  return j < text.length ? text.charAt(j) : undefined;
}

/**
 * Scans JSON text tolerantly (it is usually incomplete while being typed): records where every member and
 * item is, the string values, and, when `cursor` is given, what the cursor is on. Never throws.
 */
export function scan(text: string, cursor?: number): Scan {
  const entries = new Map<string, Entry>();
  const strings = new Map<string, string>();
  const stack: Frame[] = [];
  let context: Context | undefined;
  let rootDone = false;
  let editedKeyFrom: number | undefined;
  let contextKeys: KeyRef[] | undefined;

  const top = (): Frame | undefined => stack[stack.length - 1];
  const entry = (path: Seg[]): Entry => {
    const k = pathText(path);
    let e = entries.get(k);
    if (e === undefined) {
      e = { path };
      entries.set(k, e);
    }
    return e;
  };
  /** The path of a value starting now in the current frame. */
  const valuePath = (): Seg[] | undefined => {
    const f = top();
    if (f === undefined) {
      return rootDone ? undefined : [];
    }
    if (f.type === 'arr') {
      return f.state === 'value' ? [...f.path, f.index] : undefined;
    }
    return f.state === 'value' && f.key !== undefined ? [...f.path, f.key] : undefined;
  };
  /** The current frame when a property name may come next (an unquoted word there is a key being typed). */
  const keyFrame = (): Frame | undefined => {
    const f = top();
    return f?.type === 'obj' && (f.state === 'key' || f.state === 'after') ? f : undefined;
  };
  const afterValue = () => {
    const f = top();
    if (f === undefined) {
      rootDone = true;
    } else {
      f.state = 'after';
    }
  };
  const base = (kind: Context['kind'], path: Seg[], from: number, to: number): Context => ({
    kind, path, from, to, prefix: '', inString: false, followedByColon: false, memberFollows: false,
    needsComma: false, keys: [],
  });
  /** Context for a cursor between tokens. */
  const gap = (pos: number): Context => {
    const f = top();
    if (f === undefined) {
      return rootDone ? base('none', [], pos, pos) : base('value', [], pos, pos);
    }
    if (f.type === 'obj') {
      if (f.state === 'key' || f.state === 'after') {
        contextKeys = f.keys;
        const c = base('key', f.path, pos, pos);
        c.needsComma = f.state === 'after';
        c.memberFollows = nextNonSpace(text, pos) === '"';
        return c;
      }
      if (f.state === 'value' && f.key !== undefined) {
        return base('value', [...f.path, f.key], pos, pos);
      }
      return base('none', f.path, pos, pos);
    }
    return f.state === 'value' ? base('value', [...f.path, f.index], pos, pos) : base('none', f.path, pos, pos);
  };

  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (cursor !== undefined && context === undefined && i >= cursor && !/\s/.test(ch)) {
      context = gap(cursor);
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '"') {
      const start = i;
      let j = i + 1;
      let terminated = false;
      while (j < text.length) {
        const c = text.charAt(j);
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '"') {
          terminated = true;
          j++;
          break;
        }
        if (c === '\n') {
          break;
        }
        j++;
      }
      const end = Math.min(j, text.length);
      const raw = text.slice(start, end);
      const kf = keyFrame();
      if (cursor !== undefined && context === undefined && cursor > start
        && (terminated ? cursor < end : cursor <= end)) {
        const path = kf !== undefined ? kf.path : valuePath();
        const c = base(path === undefined ? 'none' : kf !== undefined ? 'key' : 'value', path ?? [], start, end);
        c.inString = true;
        c.prefix = text.slice(start + 1, cursor);
        if (kf !== undefined) {
          contextKeys = kf.keys;
          editedKeyFrom = start;
          c.followedByColon = nextNonSpace(text, end) === ':';
          c.memberFollows = !c.followedByColon && nextNonSpace(text, end) === '"';
          c.needsComma = kf.state === 'after';
        }
        context = c;
      }
      if (kf !== undefined) {
        kf.key = unquote(raw);
        kf.keys.push({ name: kf.key, from: start });
        kf.state = 'colon';
        entry([...kf.path, kf.key]).key = { from: start, to: end };
      } else {
        const p = valuePath();
        if (p !== undefined) {
          entry(p).value = { from: start, to: end };
          strings.set(pathText(p), unquote(raw));
        }
        afterValue();
      }
      i = end;
      continue;
    }
    if (ch === '{' || ch === '[') {
      const p = valuePath() ?? [];
      stack.push({ type: ch === '{' ? 'obj' : 'arr', path: p, start: i, state: ch === '{' ? 'key' : 'value',
        key: undefined, index: 0, keys: [] });
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      const f = top();
      if (f !== undefined && (f.type === 'obj') === (ch === '}')) {
        stack.pop();
        entry(f.path).value = { from: f.start, to: i + 1 };
        afterValue();
      }
      i++;
      continue;
    }
    if (ch === ':') {
      const f = top();
      if (f?.type === 'obj' && f.state === 'colon') {
        f.state = 'value';
      }
      i++;
      continue;
    }
    if (ch === ',') {
      const f = top();
      if (f?.type === 'obj') {
        f.state = 'key';
        f.key = undefined;
      } else if (f?.type === 'arr') {
        f.index++;
        f.state = 'value';
      }
      i++;
      continue;
    }
    if (LITERAL.test(ch)) {
      const start = i;
      let j = i;
      while (j < text.length && LITERAL.test(text.charAt(j))) {
        j++;
      }
      const kf = keyFrame();
      if (cursor !== undefined && context === undefined && cursor > start && cursor <= j) {
        const path = kf !== undefined ? kf.path : valuePath();
        const c = base(path === undefined ? 'none' : kf !== undefined ? 'key' : 'value', path ?? [], start, j);
        c.prefix = text.slice(start, cursor);
        if (kf !== undefined) {
          contextKeys = kf.keys;
          c.needsComma = kf.state === 'after';
          c.memberFollows = nextNonSpace(text, j) === '"';
        }
        context = c;
      }
      if (kf === undefined) {
        const p = valuePath();
        if (p !== undefined) {
          entry(p).value = { from: start, to: j };
        }
        afterValue();
      }
      i = j;
      continue;
    }
    i++;
  }
  if (cursor !== undefined && context === undefined) {
    context = gap(cursor);
  }
  if (context !== undefined && contextKeys !== undefined) {
    context.keys = contextKeys.filter((k) => k.from !== editedKeyFrom).map((k) => k.name);
  }
  return { entries, strings, context };
}

/** The most specific entry whose key or value contains `pos`, and which part was hit. */
export function entryAt(s: Scan, pos: number): { entry: Entry; part: 'key' | 'value' } | undefined {
  let best: { entry: Entry; part: 'key' | 'value'; size: number } | undefined;
  for (const e of s.entries.values()) {
    for (const part of ['key', 'value'] as const) {
      const span = e[part];
      if (span !== undefined && pos >= span.from && pos <= span.to) {
        const size = span.to - span.from;
        if (best === undefined || size < best.size || (size === best.size && part === 'key')) {
          best = { entry: e, part, size };
        }
      }
    }
  }
  return best === undefined ? undefined : { entry: best.entry, part: best.part };
}

/** The text range for an error at `path`: the member's key, else its value, else the nearest ancestor. */
export function spanFor(s: Scan, path: string, textLength: number): Span {
  let p = path;
  for (;;) {
    const e = s.entries.get(p);
    const span = e?.key ?? e?.value;
    if (span !== undefined) {
      return p === path || e?.value === undefined ? span : { from: e.value.from, to: Math.min(e.value.from + 1, textLength) };
    }
    if (p === '') {
      return { from: 0, to: Math.min(1, textLength) };
    }
    const cut = Math.max(p.lastIndexOf('.'), p.lastIndexOf('['));
    p = cut <= 0 ? '' : p.slice(0, cut);
  }
}
