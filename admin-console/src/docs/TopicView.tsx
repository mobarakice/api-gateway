import { useEffect, useState, type ReactNode } from 'react';
import { exampleJson, type DocTopic, type ExampleDoc, type FieldDoc } from './model';

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (copied === undefined) {
      return undefined;
    }
    const t = setTimeout(() => { setCopied(undefined); }, 2000);
    return () => { clearTimeout(t); };
  }, [copied]);
  // Clipboard access needs a secure context; without it there is nothing to offer.
  if (!('clipboard' in navigator)) {
    return null;
  }
  const copy = () => {
    navigator.clipboard.writeText(text).then(() => { setCopied(true); }, () => { setCopied(false); });
  };
  const said = copied === undefined ? '' : copied ? 'Copied' : 'Could not copy';
  return (
    <>
      <button type="button" className="doc-copy" onClick={copy}>{said === '' ? 'Copy' : said}</button>
      <span className="visually-hidden" aria-live="polite">{said}</span>
    </>
  );
}

/** A code block with a label and a Copy button. JSON is labelled as such; anything else is a terminal command. */
export function Code({ children, label }: { children: string; label?: string }) {
  const name = label ?? (/^\s*[[{]/.test(children) ? 'JSON' : 'Terminal');
  return (
    <figure className="doc-code">
      <figcaption className="doc-code-bar"><span>{name}</span><CopyButton text={children} /></figcaption>
      <pre><code>{children}</code></pre>
    </figure>
  );
}

export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="doc-step">
      <span className="doc-step-n" aria-hidden="true">{n}</span>
      <div className="doc-step-body"><h3>{title}</h3>{children}</div>
    </li>
  );
}

function show(v: FieldDoc['default']): string {
  return typeof v === 'string' ? (v === '' ? '(empty)' : v) : JSON.stringify(v);
}

/** The top-level setting a path belongs to: `retries.on` and `plugins[].name` belong to `retries` and `plugins`. */
function rootOf(path: string): string {
  return path.split(/\.|\[\]/)[0] ?? path;
}

interface FieldGroup { root: string; head?: FieldDoc; rows: FieldDoc[] }

/** Plain settings in one table; each setting that has settings of its own gets a table of its own. */
function groupFields(fields: readonly FieldDoc[]): { plain: FieldDoc[]; groups: FieldGroup[] } {
  const nested = new Set(fields.filter((f) => f.path !== rootOf(f.path)).map((f) => rootOf(f.path)));
  const groups = new Map<string, FieldGroup>();
  const plain: FieldDoc[] = [];
  for (const f of fields) {
    const root = rootOf(f.path);
    if (!nested.has(root)) {
      plain.push(f);
      continue;
    }
    const g = groups.get(root) ?? { root, rows: [] };
    groups.set(root, g);
    if (f.path === root) {
      g.head = f;
    } else {
      g.rows.push(f);
    }
  }
  return { plain, groups: [...groups.values()] };
}

function FieldRow({ f }: { f: FieldDoc }) {
  const cut = f.path.lastIndexOf('.') + 1;
  return (
    <tr>
      <th scope="row">
        <code className="doc-name">{cut > 0 && <span className="doc-name-parent">{f.path.slice(0, cut)}</span>}
          {f.path.slice(cut)}</code>
        {f.required === true && <span className="doc-required">Required</span>}
      </th>
      <td className="doc-type">{f.type}</td>
      {f.default === undefined
        ? <td className="doc-default doc-none"><span aria-label="none">—</span></td>
        : <td className="doc-default"><code className="doc-chip">{show(f.default)}</code></td>}
      <td className="doc-meaning">
        {f.meaning}
        {f.values !== undefined && (
          <span className="doc-values">One of {f.values.map((v) => <code key={String(v)}>{String(v)}</code>)}</span>
        )}
      </td>
    </tr>
  );
}

function FieldTable({ caption, rows }: { caption: string; rows: readonly FieldDoc[] }) {
  return (
    <div className="table-scroll">
      <table className="doc-fields">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr><th scope="col">Setting</th><th scope="col">Type</th><th scope="col">Default</th>
            <th scope="col">What it means</th></tr>
        </thead>
        <tbody>{rows.map((f) => <FieldRow key={f.path} f={f} />)}</tbody>
      </table>
    </div>
  );
}

function Settings({ topic, fields }: { topic: DocTopic; fields: readonly FieldDoc[] }) {
  const { plain, groups } = groupFields(fields);
  return (
    <>
      <div className="doc-section-head">
        <h2 id="settings">Settings</h2>
        <span className="doc-legend"><span className="doc-required">Required</span> must be filled in · — means no
          default</span>
      </div>
      {plain.length > 0 && <FieldTable caption={`Settings of ${topic.title}`} rows={plain} />}
      {groups.map((g, i) => (
        <details key={g.root} className="doc-group" open={i === 0}>
          <summary>
            <code>{g.root}</code>
            {g.head !== undefined && <span className="muted">{g.head.type}</span>}
            <span className="doc-group-count">{g.rows.length} {g.rows.length === 1 ? 'setting' : 'settings'}</span>
          </summary>
          <div className="doc-group-body">
            {g.head !== undefined && <p>{g.head.meaning}</p>}
            <FieldTable caption={`Settings of ${topic.title}: ${g.root}`} rows={g.rows} />
          </div>
        </details>
      ))}
    </>
  );
}

function Example({ topic, ex }: { topic: DocTopic; ex: ExampleDoc }) {
  const [tab, setTab] = useState<'json' | 'try'>('json');
  const shown = ex.curl === undefined ? 'json' : tab;
  return (
    <div className="doc-example">
      <div className="doc-example-head">
        <h3>{ex.title}</h3>
        {ex.note}
      </div>
      {ex.curl !== undefined && (
        <div className="segmented" role="group" aria-label={`${ex.title}: show`}>
          <button type="button" className="seg" aria-pressed={shown === 'json'} onClick={() => { setTab('json'); }}>
            JSON</button>
          <button type="button" className="seg" aria-pressed={shown === 'try'} onClick={() => { setTab('try'); }}>
            Try it</button>
        </div>
      )}
      {shown === 'json' || ex.curl === undefined
        ? <Code label="What the JSON tab shows">{exampleJson(topic, ex)}</Code>
        : <Code label="Terminal">{ex.curl}</Code>}
    </div>
  );
}

/** One docs page. Pages with settings always show the same parts in the same order. */
export function TopicView({ topic }: { topic: DocTopic }) {
  const hasSchemaParts = topic.schema !== undefined;
  const parts: { id: string; label: string }[] = [];
  if (hasSchemaParts) {
    parts.push({ id: 'what', label: 'What it is' });
  }
  if (topic.fields !== undefined) {
    parts.push({ id: 'settings', label: `Settings · ${topic.fields.length}` });
  }
  if (topic.steps !== undefined && hasSchemaParts) {
    parts.push({ id: 'setup', label: 'Set it up' });
  }
  if (topic.examples !== undefined) {
    parts.push({ id: 'examples', label: topic.examples.length === 1 ? 'Example' : 'Examples' });
  }
  return (
    <>
      {parts.length > 1 && (
        <nav aria-label="On this page" className="doc-toc">
          {parts.map((p) => <a key={p.id} href={`#${p.id}`}>{p.label}</a>)}
        </nav>
      )}
      {hasSchemaParts && <h2 id="what">What it is</h2>}
      {topic.intro}
      {topic.fields !== undefined && <Settings topic={topic} fields={topic.fields} />}
      {topic.steps !== undefined && (
        <>
          <h2 id="setup">{topic.stepsHeading ?? 'Set it up in the console'}</h2>
          <ol className="doc-steps">
            {topic.steps.map((s, i) => <Step key={s.title} n={i + 1} title={s.title}>{s.body}</Step>)}
          </ol>
        </>
      )}
      {topic.examples !== undefined && (
        <>
          <h2 id="examples">{topic.examples.length === 1 ? 'Example' : 'Examples'}</h2>
          {topic.examples.map((ex) => <Example key={ex.title} topic={topic} ex={ex} />)}
        </>
      )}
      {topic.after}
    </>
  );
}
