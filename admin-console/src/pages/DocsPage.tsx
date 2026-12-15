import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { DOC_GROUPS, type DocTopic } from '../docs/model';
import { TOPICS } from '../docs/topics';
import { TopicView } from '../docs/TopicView';

function searchText(t: DocTopic): string {
  return `${t.title} ${t.keywords} ${(t.fields ?? []).map((f) => f.path).join(' ')}`.toLowerCase();
}

function Overview({ topics }: { topics: readonly DocTopic[] }) {
  return (
    <>
      <p>New here? Read <Link to="/docs/concepts">How it fits together</Link>, then follow
        {' '}<Link to="/docs/first-api">Expose your first API</Link>. Every object, plugin and setting has its own
        page with the same parts: what it is, what each setting means, how to set it up in this console, and an
        example you can copy.</p>
      {DOC_GROUPS.map((g) => {
        const list = topics.filter((t) => t.group === g);
        const id = `overview-${g.toLowerCase().replace(/\s+/g, '-')}`;
        return list.length === 0 ? null : (
          <section key={g} aria-labelledby={id}>
            <h2 id={id}>{g}</h2>
            <ul className="doc-overview">
              {list.map((t) => (
                <li key={t.id}><Link to={`/docs/${t.id}`}>{t.title}</Link><span className="muted"> — {t.summary}</span></li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

function Pager({ index }: { index: number }) {
  const prev = TOPICS[index - 1];
  const next = TOPICS[index + 1];
  return (
    <nav aria-label="Previous and next topic" className="doc-pager">
      {prev ? <Link to={`/docs/${prev.id}`} rel="prev"><span aria-hidden="true">‹ </span>{prev.title}</Link> : <span />}
      {next ? <Link to={`/docs/${next.id}`} rel="next">{next.title}<span aria-hidden="true"> ›</span></Link> : <span />}
    </nav>
  );
}

/** In-console guide: `/docs` lists every topic, `/docs/<topic>` shows one. Field names follow the schemas. */
export function DocsPage() {
  const { topic: topicId } = useParams();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const q = query.trim().toLowerCase();
  const shown = useMemo(() => (q === '' ? TOPICS : TOPICS.filter((t) => searchText(t).includes(q))), [q]);
  const index = TOPICS.findIndex((t) => t.id === topicId);
  const topic = TOPICS[index];
  useEffect(() => {
    heading.current?.focus();
  }, [topicId]);
  // Old links such as /docs#routes now live at /docs/routes.
  const legacy = decodeURIComponent(location.hash.slice(1));
  if (topicId === undefined && TOPICS.some((t) => t.id === legacy)) {
    return <Navigate to={`/docs/${legacy}`} replace />;
  }
  return (
    <section aria-labelledby="page-title" className="docs">
      <h1 id="page-title">Docs and tutorials</h1>
      <p className="muted">Plain-language guides for setting up the gateway from this console.</p>
      <div className="docs-layout">
        <nav aria-label="Topics" className="docs-nav">
          <div className="field">
            <label htmlFor="docs-search">Search the docs</label>
            <input id="docs-search" type="search" value={query} placeholder="cors, upstream, API key…"
              onChange={(e) => { setQuery(e.target.value); }} />
          </div>
          <p><Link to="/docs">All topics</Link></p>
          {DOC_GROUPS.map((g) => {
            const list = shown.filter((t) => t.group === g);
            return list.length === 0 ? null : (
              <div key={g}>
                <h2 className="docs-nav-group">{g}</h2>
                <ul>{list.map((t) => (
                  <li key={t.id}><Link to={`/docs/${t.id}`} aria-current={t.id === topicId ? 'page' : undefined}>{t.title}</Link></li>
                ))}</ul>
              </div>
            );
          })}
          {shown.length === 0 && <p role="status">Nothing matches “{query}”.</p>}
        </nav>
        <div className="docs-body">
          {topicId === undefined && <Overview topics={shown} />}
          {topicId !== undefined && topic === undefined && (
            <p role="status">There is no docs page called “{topicId}”. <Link to="/docs">See all topics</Link>.</p>
          )}
          {topic !== undefined && (
            <article key={topic.id} className="doc-topic" aria-labelledby="topic-title">
              <h2 id="topic-title" ref={heading} tabIndex={-1}>{topic.title}</h2>
              <TopicView topic={topic} />
              <Pager index={index} />
            </article>
          )}
        </div>
      </div>
    </section>
  );
}
