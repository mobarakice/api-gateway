import type { ReactNode } from 'react';
import { exampleJson, type DocTopic, type FieldDoc } from './model';

export function Code({ children }: { children: string }) {
  return <pre className="doc-code"><code>{children}</code></pre>;
}

export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="doc-step">
      <span className="doc-step-n" aria-hidden="true">{n}</span>
      <div><h4>{title}</h4>{children}</div>
    </li>
  );
}

function show(v: FieldDoc['default']): string {
  return typeof v === 'string' ? (v === '' ? '(empty)' : v) : JSON.stringify(v);
}

function FieldTable({ topic }: { topic: DocTopic }) {
  const fields = topic.fields ?? [];
  return (
    <div className="table-scroll">
      <table className="doc-fields">
        <caption className="visually-hidden">Settings of {topic.title}</caption>
        <thead>
          <tr><th scope="col">Setting</th><th scope="col">Type</th><th scope="col">Default</th>
            <th scope="col">What it means</th></tr>
        </thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f.path}>
              <th scope="row"><code>{f.path}</code></th>
              <td>{f.type}{f.required === true && <strong className="doc-required"> · required</strong>}</td>
              <td>{f.default === undefined ? <span aria-label="none">—</span> : <code>{show(f.default)}</code>}</td>
              <td>
                {f.meaning}
                {f.values !== undefined && (
                  <span className="doc-values"> One of: {f.values.map((v, i) => (
                    <span key={String(v)}>{i > 0 && ', '}<code>{String(v)}</code></span>))}.</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One docs page. Pages with settings always show the same parts in the same order. */
export function TopicView({ topic }: { topic: DocTopic }) {
  const hasSchemaParts = topic.schema !== undefined;
  return (
    <>
      {hasSchemaParts && <h3>What it is</h3>}
      {topic.intro}
      {topic.fields !== undefined && (
        <>
          <h3>Settings</h3>
          <FieldTable topic={topic} />
        </>
      )}
      {topic.steps !== undefined && (
        <>
          <h3>{topic.stepsHeading ?? 'Set it up in the console'}</h3>
          <ol className="doc-steps">
            {topic.steps.map((s, i) => <Step key={s.title} n={i + 1} title={s.title}>{s.body}</Step>)}
          </ol>
        </>
      )}
      {topic.examples !== undefined && (
        <>
          <h3>{topic.examples.length === 1 ? 'Example' : 'Examples'}</h3>
          {topic.examples.map((ex) => (
            <div key={ex.title} className="doc-example">
              <h4>{ex.title}</h4>
              {ex.note}
              <p className="muted">What the JSON tab shows:</p>
              <Code>{exampleJson(topic, ex)}</Code>
              {ex.curl !== undefined && (
                <>
                  <p className="muted">Try it:</p>
                  <Code>{ex.curl}</Code>
                </>
              )}
            </div>
          ))}
        </>
      )}
      {topic.after}
    </>
  );
}
