import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { kindBySlug } from '../kinds';
import { DOC_GROUPS, type DocGroup, type DocTopic } from '../docs/model';
import { TOPICS } from '../docs/topics';
import { TopicView } from '../docs/TopicView';

function searchText(t: DocTopic): string {
  return `${t.id} ${t.title} ${t.keywords} ${(t.fields ?? []).map((f) => f.path).join(' ')}`.toLowerCase();
}

function slug(text: string): string {
  return text.toLowerCase().replace(/\s+/g, '-');
}

const TUTORIALS = TOPICS.filter((t) => t.group === 'Tutorials');

/** Where the console edits what a page describes, if it has one place. */
function consoleLink(topic: DocTopic): { to: string; label: string } | undefined {
  if (topic.id === 'settings') {
    return { to: '/settings', label: 'Open Settings' };
  }
  if (topic.schema?.kind === 'plugin') {
    return { to: '/plugins', label: 'Open the plugin catalog' };
  }
  const kind = topic.schema?.kind === 'object' ? kindBySlug(topic.id) : undefined;
  return kind === undefined ? undefined : { to: `/objects/${kind.slug}`, label: `Open ${kind.label}` };
}

function TopicNav({ shown, current, searching }: { shown: readonly DocTopic[]; current?: DocTopic; searching: boolean }) {
  const [opened, setOpened] = useState<ReadonlySet<DocGroup>>(new Set());
  const toggle = (g: DocGroup) => {
    setOpened((prev) => {
      const next = new Set(prev);
      if (next.has(g)) {
        next.delete(g);
      } else {
        next.add(g);
      }
      return next;
    });
  };
  return (
    <>
      <p className="docs-home-link"><Link to="/docs" aria-current={current === undefined ? 'page' : undefined}>Docs home</Link></p>
      {DOC_GROUPS.map((g) => {
        const list = shown.filter((t) => t.group === g);
        if (list.length === 0) {
          return null;
        }
        // The reader's own group stays open (on the home page: Get started), and so does every group while searching.
        const fixed = searching || g === (current?.group ?? 'Get started');
        const open = fixed || opened.has(g);
        const id = `docs-nav-${slug(g)}`;
        return (
          <div key={g} className="docs-nav-group">
            <h2>
              {fixed ? <span className="docs-nav-label">{g}</span> : (
                <button type="button" className="docs-nav-toggle" aria-expanded={open} aria-controls={id}
                  onClick={() => { toggle(g); }}>{g}</button>
              )}
            </h2>
            <ul id={id} hidden={!open}>
              {list.map((t) => (
                <li key={t.id}>
                  <Link to={`/docs/${t.id}`} aria-current={t.id === current?.id ? 'page' : undefined}>
                    {g === 'Tutorials' && <span className="docs-nav-n" aria-hidden="true">{TUTORIALS.indexOf(t) + 1}</span>}
                    {t.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </>
  );
}

function Overview({ topics }: { topics: readonly DocTopic[] }) {
  return (
    <>
      <h1 id="page-title">Docs and tutorials</h1>
      <p className="doc-lead">Plain-language guides for setting up the gateway from this console. Every object, plugin
        and setting has its own page: what it is, what each setting means, how to set it up, and an example to copy.</p>
      <div className="docs-home-cards">
        {DOC_GROUPS.map((g) => {
          const list = topics.filter((t) => t.group === g);
          return list.length === 0 ? null : <OverviewGroup key={g} group={g} list={list} />;
        })}
      </div>
    </>
  );
}

function OverviewGroup({ group, list }: { group: DocGroup; list: readonly DocTopic[] }) {
  const id = `overview-${slug(group)}`;
  if (group === 'Tutorials') {
    return (
      <section aria-labelledby={id} className="docs-home-block">
        <h2 id={id}>{group}</h2>
        <ol className="docs-tutorials">
          {list.map((t) => (
            <li key={t.id}>
              <Link to={`/docs/${t.id}`}>
                <span className="docs-tutorial-n" aria-hidden="true">{TUTORIALS.indexOf(t) + 1}</span>
                <span className="docs-tutorial-text"><strong>{t.title}</strong><span className="muted"> — {t.summary}</span></span>
                {t.minutes !== undefined && <span className="muted docs-tutorial-time">{t.minutes} min</span>}
              </Link>
            </li>
          ))}
        </ol>
      </section>
    );
  }
  if (group === 'Get started') {
    return (
      <section aria-labelledby={id} className="docs-home-block">
        <h2 id={id}>{group}</h2>
        <ul className="docs-start">
          {list.map((t) => (
            <li key={t.id}><Link to={`/docs/${t.id}`}><strong>{t.title}</strong><span className="muted">{t.summary}</span></Link></li>
          ))}
        </ul>
      </section>
    );
  }
  return (
    <section aria-labelledby={id} className={list.length > 6 ? 'docs-home-card docs-home-card-wide' : 'docs-home-card'}>
      <h2 id={id}>{group}</h2>
      <ul>
        {list.map((t) => <li key={t.id}><Link to={`/docs/${t.id}`}>{t.title}</Link></li>)}
      </ul>
    </section>
  );
}

function Pager({ index }: { index: number }) {
  const prev = TOPICS[index - 1];
  const next = TOPICS[index + 1];
  return (
    <nav aria-label="Previous and next topic" className="doc-pager">
      {prev ? (
        <Link to={`/docs/${prev.id}`} rel="prev">
          <span className="muted">Previous</span><strong>{prev.title}</strong>
        </Link>
      ) : <span />}
      {next ? (
        <Link to={`/docs/${next.id}`} rel="next" className="doc-pager-next">
          <span className="muted">Next</span><strong>{next.title}</strong>
        </Link>
      ) : <span />}
    </nav>
  );
}

function TutorialMeta({ topic }: { topic: DocTopic }) {
  const n = TUTORIALS.indexOf(topic) + 1;
  return (
    <ul className="doc-meta" aria-label="About this tutorial">
      <li>Tutorial {n} of {TUTORIALS.length}</li>
      {topic.minutes !== undefined && <li>About {topic.minutes} minutes</li>}
      {topic.role !== undefined && <li>Needs the {topic.role} role</li>}
      {topic.steps !== undefined && <li>{topic.steps.length} steps</li>}
    </ul>
  );
}

function Topic({ topic, index, heading }: { topic: DocTopic; index: number; heading: RefObject<HTMLHeadingElement | null> }) {
  const open = consoleLink(topic);
  return (
    <article className="doc-topic">
      <p className="crumbs"><Link to="/docs">Docs</Link> <span aria-hidden="true">/</span> {topic.group}</p>
      <div className="doc-head">
        <h1 id="page-title" ref={heading} tabIndex={-1}>{topic.title}</h1>
        {open !== undefined && <Link className="btn btn-small" to={open.to}>{open.label}</Link>}
      </div>
      <p className="doc-lead">{topic.summary}</p>
      {topic.group === 'Tutorials' && <TutorialMeta topic={topic} />}
      <TopicView topic={topic} />
      <Pager index={index} />
    </article>
  );
}

/** In-console guide: `/docs` is the docs home, `/docs/<topic>` shows one topic. Field names follow the schemas. */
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
      <div className="docs-layout">
        <nav aria-label="Topics" className="docs-nav">
          <div className="field">
            <label htmlFor="docs-search">Search the docs</label>
            <input id="docs-search" type="search" value={query} placeholder="cors, timeout, API key…"
              onChange={(e) => { setQuery(e.target.value); }} />
          </div>
          <TopicNav shown={shown} current={topic} searching={q !== ''} />
          {shown.length === 0 && <p role="status">Nothing matches “{query}”.</p>}
        </nav>
        <div className="docs-body">
          {topicId === undefined && <Overview topics={shown} />}
          {topicId !== undefined && topic === undefined && (
            <>
              <h1 id="page-title">Docs and tutorials</h1>
              <p role="status">There is no docs page called “{topicId}”. <Link to="/docs">See all topics</Link>.</p>
            </>
          )}
          {topic !== undefined && <Topic key={topic.id} topic={topic} index={index} heading={heading} />}
        </div>
      </div>
    </section>
  );
}
