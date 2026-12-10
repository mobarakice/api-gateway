import {
  autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, pickedCompletion, startCompletion,
  type Completion, type CompletionContext, type CompletionResult,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { forceLinting, linter, lintKeymap, type Diagnostic } from '@codemirror/lint';
import { Annotation, Compartment, EditorState, type Extension } from '@codemirror/state';
import { drawSelection, EditorView, hoverTooltip, keymap, lineNumbers, type Tooltip } from '@codemirror/view';
import { classHighlighter } from '@lezer/highlight';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Json } from '../api/types';
import type { Schema } from '../schema/model';
import { entryAt, scan, type Context } from './jsonScan';
import {
  describeNode, keyOptions, locate, problems, refsFor, standalone, valueOptions, type Option, type SchemaConfig,
} from './schemaSupport';

export interface JsonEditorProps {
  label: string;
  hint?: string | undefined;
  required?: boolean | undefined;
  value: Json | undefined;
  /** Called with the parsed value, or with `valid: false` (and the value left as it was) on a syntax error. */
  onChange: (value: Json | undefined, valid: boolean) => void;
  /** Schema of the value, and the document it is part of (for `$ref`s). Without one: plain JSON. */
  schema?: Schema | undefined;
  root?: Schema | undefined;
  /** Errors by path relative to the value (server field errors), shown on the text and below it. */
  errors?: ReadonlyMap<string, readonly string[]> | undefined;
  plugins?: ReadonlyMap<string, Schema> | undefined;
  refs?: Readonly<Record<string, readonly string[]>> | undefined;
  ownPlugin?: string | undefined;
  ownPluginAt?: string | undefined;
  disabled?: boolean | undefined;
  minLines?: number | undefined;
}

const NO_PLUGINS: ReadonlyMap<string, Schema> = new Map();
const NO_ERRORS: ReadonlyMap<string, readonly string[]> = new Map();
/** Marks transactions that load a value from outside (not typed): they are not echoed back. */
const external = Annotation.define<boolean>();

function config(p: JsonEditorProps): SchemaConfig {
  return { schema: p.schema, root: p.root ?? p.schema, plugins: p.plugins ?? NO_PLUGINS, ownPlugin: p.ownPlugin,
    ownPluginAt: p.ownPluginAt,
    refs: p.refs ?? {} };
}

function format(v: Json | undefined): string {
  return v === undefined ? '' : JSON.stringify(v, null, 2);
}

let appSheet: CSSStyleSheet | undefined;

/**
 * The editor lives in a shadow root: there CodeMirror styles itself with constructable stylesheets, which
 * `style-src 'self'` allows (in the document it would inject <style> elements, which the CSP blocks). The
 * console's own rules are adopted too, so labels, hints and errors look like every other field.
 */
function adoptAppStyles(root: ShadowRoot) {
  if (typeof CSSStyleSheet === 'undefined' || !('replaceSync' in CSSStyleSheet.prototype)
    || !('adoptedStyleSheets' in root)) {
    return;
  }
  if (appSheet === undefined) {
    const css: string[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        // A cross-origin stylesheet is unreadable by design; the console serves none, so nothing is lost.
        continue;
      }
      for (const r of Array.from(rules)) {
        css.push(r.cssText);
      }
    }
    appSheet = new CSSStyleSheet();
    appSheet.replaceSync(css.join('\n'));
  }
  const sheet = appSheet;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets.filter((s) => s !== sheet), sheet];
}

/** Text-only info box (no HTML parsing: Trusted Types). The first line is the heading. */
function infoDom(text: string, className: string): HTMLElement {
  const box = document.createElement('div');
  box.className = className;
  text.split('\n').forEach((line, i) => {
    const el = document.createElement(i === 0 ? 'strong' : 'p');
    el.textContent = line;
    box.append(el);
  });
  return box;
}

function keyCompletion(o: Option, c: Context): Completion {
  return {
    label: c.inString ? JSON.stringify(o.text) : o.text,
    displayLabel: o.text,
    detail: o.detail,
    info: o.info === undefined ? undefined : () => infoDom(o.info ?? '', 'json-info'),
    boost: o.boost,
    apply: (view, completion, from, to) => {
      const name = JSON.stringify(o.text);
      const lead = c.needsComma ? ', ' : '';
      let insert: string;
      let cursor: number;
      if (c.followedByColon) {
        insert = `${lead}${name}`;
        cursor = insert.length;
      } else {
        const v = o.value ?? { text: '', cursor: 0, suggestMore: false };
        insert = `${lead}${name}: ${v.text}`;
        cursor = lead.length + name.length + 2 + v.cursor;
        if (c.memberFollows) {
          insert += ',';
        }
      }
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + cursor },
        annotations: pickedCompletion.of(completion), userEvent: 'input.complete', scrollIntoView: true });
      if (!c.followedByColon && o.value?.suggestMore === true) {
        queueMicrotask(() => { startCompletion(view); });
      }
    },
  };
}

/**
 * Replaces a non-empty selection with inserted text as an editor transaction instead of letting the browser edit
 * the DOM. Chrome's native insertText over several highlighted spans (IME commit, dictation, autocorrect,
 * execCommand) tries to keep their look with inline `style` attributes, which the CSP refuses (style-src-attr).
 * Plain typing is left alone; the input handlers (bracket wrapping) still run, and completion still triggers.
 */
const replaceSelectionInput = EditorView.domEventHandlers({
  beforeinput(e, view) {
    if ((e.inputType !== 'insertText' && e.inputType !== 'insertReplacementText') || e.isComposing
      || view.state.readOnly) {
      return false;
    }
    // The range the browser is about to replace. The editor's own selection can lag behind a DOM selection made
    // just before (it syncs on selectionchange), so prefer the event's target range.
    let { from, to } = view.state.selection.main;
    const [target] = e.getTargetRanges();
    if (target) {
      try {
        const a = view.posAtDOM(target.startContainer, target.startOffset);
        const b = view.posAtDOM(target.endContainer, target.endOffset);
        from = Math.min(a, b);
        to = Math.max(a, b);
      } catch {
        return false;
      }
    }
    if (from === to) {
      return false;
    }
    const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
    e.preventDefault();
    const tr = () => view.state.update({ changes: { from, to, insert: text },
      selection: { anchor: from + text.length }, userEvent: 'input.type', scrollIntoView: true });
    for (const handle of view.state.facet(EditorView.inputHandler)) {
      if (handle(view, from, to, text, tr)) {
        return true;
      }
    }
    view.dispatch(tr());
    return true;
  },
});

function valueCompletion(o: Option): Completion {
  const scaffold = o.text === '{}' || o.text === '[]';
  return {
    label: o.text, detail: o.detail, boost: o.boost,
    apply: (view, completion, from, to) => {
      view.dispatch({ changes: { from, to, insert: o.text }, selection: { anchor: from + (scaffold ? 1 : o.text.length) },
        annotations: pickedCompletion.of(completion), userEvent: 'input.complete' });
    },
  };
}

/** Colours come from the console's CSS variables, so both themes keep their contrast. */
function theme(minLines: number): Extension {
  return EditorView.theme({
    '&': { backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)',
      borderRadius: '4px', fontSize: '0.8125rem' },
    '&.cm-focused': { outline: '3px solid var(--focus)', outlineOffset: '2px' },
    '.cm-content': { caretColor: 'var(--text)', minHeight: `${minLines * 1.4}em` },
    '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', maxHeight: '30rem',
      lineHeight: '1.4' },
    '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--muted)', borderRight: '1px solid var(--border)' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground':
      { background: 'var(--info-bg)' },
    '.cm-cursor': { borderLeftColor: 'var(--text)' },
    '.cm-tooltip': { backgroundColor: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)',
      borderRadius: '4px' },
    // Same selector weight as the base theme's rule, so this one wins.
    '.cm-tooltip.cm-tooltip-autocomplete > ul': { maxHeight: 'none', overflow: 'visible' },
    '.cm-tooltip-autocomplete > ul > li': { padding: '0.15rem 0.5rem' },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)',
      color: 'var(--accent-text)' },
    '.cm-completionDetail': { fontStyle: 'normal', opacity: '1', marginLeft: '0.75em' },
    '.cm-tooltip.cm-completionInfo': { maxWidth: '26rem', padding: '0.4rem 0.6rem' },
    // Marks on text spans use outline/box-shadow only. Chrome's editing code carries background-color, colour and
    // text-decoration of spans into inline style attributes when a selection across them is replaced, and the CSP
    // (style-src-attr) refuses those. The lint theme's data: SVG underline is refused by img-src too.
    '.cm-lintRange-error, .cm-lintRange-warning, .cm-lintRange-info, .cm-lintRange-hint': {
      backgroundImage: 'none', boxShadow: 'inset 0 -2px 0 var(--danger)' },
    '.cm-lint-marker-error, .cm-lint-marker-warning, .cm-lint-marker-info': { content: 'none' },
    '.cm-diagnostic-error': { borderLeft: '4px solid var(--danger)' },
    '&.cm-focused .cm-matchingBracket, .cm-matchingBracket': { backgroundColor: 'transparent',
      outline: '2px solid var(--ok)' },
    '&.cm-focused .cm-nonmatchingBracket, .cm-nonmatchingBracket': { backgroundColor: 'transparent',
      outline: '2px solid var(--danger)' },
  });
}

function Editor(p: JsonEditorProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const latest = useRef(p);
  useLayoutEffect(() => {
    latest.current = p;
  });
  const viewRef = useRef<EditorView | null>(null);
  const emitted = useRef(p.value === undefined ? '' : JSON.stringify(p.value));
  const compartments = useMemo(() => ({ editable: new Compartment(), attrs: new Compartment() }), []);
  const [syntaxError, setSyntaxError] = useState(false);
  const [found, setFound] = useState<readonly string[]>([]);

  const server = useMemo(() => [...(p.errors ?? NO_ERRORS)].flatMap(([path, msgs]) =>
    msgs.map((m) => (path === '' ? m : `${path}: ${m}`))), [p.errors]);
  const shown = useMemo(() => [...new Set([...found, ...server])], [found, server]);
  const invalid = shown.length > 0 || syntaxError;
  const describedBy = [p.hint ? hintId : undefined, invalid ? errId : undefined].filter(Boolean).join(' ');

  const attrs = useCallback((d: string, bad: boolean) => EditorView.contentAttributes.of({
    'aria-labelledby': labelId, ...(d === '' ? {} : { 'aria-describedby': d }),
    ...(bad ? { 'aria-invalid': 'true' } : {}), ...(p.required === true ? { 'aria-required': 'true' } : {}),
  }), [labelId, p.required]);

  const mount = useCallback((el: HTMLDivElement | null) => {
    if (el === null) {
      return undefined;
    }
    const report = (messages: readonly string[]) => {
      setFound((prev) => (prev.join('\n') === messages.join('\n') ? prev : messages));
    };
    const complete = (ctx: CompletionContext): CompletionResult | null => {
      const cfg = config(latest.current);
      if (cfg.schema === undefined) {
        return null;
      }
      const s = scan(ctx.state.doc.toString(), ctx.pos);
      const c = s.context;
      if (c === undefined || c.kind === 'none' || (!ctx.explicit && !c.inString && c.prefix === '')) {
        return null;
      }
      const node = locate(cfg, s.strings, c.path);
      if (node === undefined) {
        return null;
      }
      const options = c.kind === 'key' ? keyOptions(node, c.keys).map((o) => keyCompletion(o, c))
        : valueOptions(node, refsFor(cfg, c.path)).map(valueCompletion);
      return options.length === 0 ? null : { from: c.from, to: c.to, options };
    };
    const hover = (view: EditorView, pos: number): Tooltip | null => {
      const cfg = config(latest.current);
      const s = scan(view.state.doc.toString());
      const hit = entryAt(s, pos);
      if (hit === undefined || hit.entry.path.length === 0) {
        return null;
      }
      const loc = locate(cfg, s.strings, hit.entry.path);
      const span = hit.part === 'key' ? hit.entry.key : hit.entry.value;
      if (loc === undefined || span === undefined) {
        return null;
      }
      const last = hit.entry.path[hit.entry.path.length - 1];
      const name = typeof last === 'string' ? last : `item ${(last ?? 0) + 1}`;
      return { pos: span.from, end: span.to, above: true,
        create: () => ({ dom: infoDom(describeNode(loc.node, loc.root, name).join('\n'), 'json-info') }) };
    };
    const lint = (view: EditorView): Diagnostic[] => {
      const cur = latest.current;
      const text = view.state.doc.toString();
      if (text.trim() === '') {
        report([]);
        return [];
      }
      let value: Json;
      try {
        value = JSON.parse(text) as Json;
      } catch {
        // A syntax error is the normal state while typing; the JSON linter positions it.
        const d = jsonParseLinter()(view);
        report(d.map((x) => `not valid JSON: ${x.message}`));
        return d;
      }
      const cfg = config(cur);
      const schema = cfg.schema === undefined ? undefined : standalone(cfg.schema, cfg.root ?? cfg.schema);
      const ps = problems(cfg, schema, value, scan(text), text.length, cur.errors ?? NO_ERRORS);
      report(ps.map((x) => x.message));
      return ps.map((x) => ({ from: x.from, to: x.to, severity: 'error', message: x.message }));
    };
    const view = new EditorView({
      parent: el,
      root: el.getRootNode() as ShadowRoot | Document,
      state: EditorState.create({
        doc: format(latest.current.value),
        extensions: [
          lineNumbers(), foldGutter(), history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(),
          json(), syntaxHighlighting(classHighlighter), replaceSelectionInput,
          // A sliding window of options instead of a scrolling list: a scroll container that keyboard users cannot
          // focus fails WCAG (axe scrollable-region-focusable); arrows still reach every option, typing filters.
          autocompletion({ override: [complete], icons: false, maxRenderedOptions: 12 }),
          linter(lint, { delay: 300 }),
          hoverTooltip(hover, { hoverTime: 350 }),
          // No Tab binding (no indentWithTab): Tab leaves the editor, so keyboard users are never trapped.
          keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap,
            ...lintKeymap]),
          compartments.attrs.of(attrs('', false)),
          compartments.editable.of([EditorView.editable.of(latest.current.disabled !== true),
            EditorState.readOnly.of(latest.current.disabled === true)]),
          EditorView.updateListener.of((u) => {
            if (!u.docChanged || u.transactions.some((t) => t.annotation(external) === true)) {
              return;
            }
            const text = u.state.doc.toString();
            if (text.trim() === '') {
              emitted.current = '';
              setSyntaxError(false);
              latest.current.onChange(undefined, true);
              return;
            }
            let v: Json;
            try {
              v = JSON.parse(text) as Json;
            } catch {
              // Keep the last valid value; the error is shown on the text and below it.
              setSyntaxError(true);
              latest.current.onChange(undefined, false);
              return;
            }
            emitted.current = JSON.stringify(v);
            setSyntaxError(false);
            latest.current.onChange(v, true);
          }),
          theme(latest.current.minLines ?? 6),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [attrs, compartments]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: compartments.attrs.reconfigure(attrs(describedBy, invalid)) });
  }, [attrs, compartments, describedBy, invalid]);

  useEffect(() => {
    const disabled = p.disabled === true;
    viewRef.current?.dispatch({ effects: compartments.editable.reconfigure([EditorView.editable.of(!disabled),
      EditorState.readOnly.of(disabled)]) });
  }, [compartments, p.disabled]);

  // A value set from outside (not typed here) replaces the text.
  useEffect(() => {
    const view = viewRef.current;
    const text = p.value === undefined ? '' : JSON.stringify(p.value);
    if (view === null || text === emitted.current) {
      return;
    }
    emitted.current = text;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: format(p.value) },
      annotations: external.of(true) });
  }, [p.value]);

  useEffect(() => {
    const view = viewRef.current;
    if (view !== null) {
      forceLinting(view);
    }
  }, [p.errors, p.schema, p.plugins, p.ownPlugin, p.ownPluginAt]);

  return (
    <div className={invalid ? 'field field-wide field-invalid json-editor' : 'field field-wide json-editor'}>
      <span className="label" id={labelId}>
        {p.label}
        {p.required && <span className="req" aria-hidden="true"> *</span>}
        {p.required && <span className="visually-hidden"> (required)</span>}
      </span>
      {p.hint && <p className="hint" id={hintId}>{p.hint}</p>}
      <div ref={mount} />
      {invalid && (
        <ul className="field-errors" id={errId}>
          {syntaxError && found.length === 0 && <li>not valid JSON</li>}
          {shown.slice(0, 20).map((e) => <li key={e}>{e}</li>)}
          {shown.length > 20 && <li>… and {shown.length - 20} more</li>}
        </ul>
      )}
    </div>
  );
}

/**
 * JSON editor with schema-driven suggestions (Ctrl+Space: fields with their defaults, enum values, known
 * IDs), hover help, and errors from the schema and the server on the text. Lazy-loaded: see LazyJsonEditor.
 */
export default function JsonEditor(p: JsonEditorProps) {
  const [shadow, setShadow] = useState<ShadowRoot | null>(null);
  const host = useCallback((el: HTMLDivElement | null) => {
    if (el === null) {
      return;
    }
    const root = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    adoptAppStyles(root);
    setShadow(root);
  }, []);
  return (
    <div ref={host} className="json-editor-host">
      {shadow !== null && createPortal(<Editor {...p} />, shadow)}
    </div>
  );
}
