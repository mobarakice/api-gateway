import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useChangeSet, useList, useMe, useStage } from '../api/hooks';
import type { StagedOp, StoredObject } from '../api/types';
import { useActiveChangeSet } from '../components/ActiveChangeSet';
import { isPublished, PublishBadge, savedVersion, withPublished } from '../components/Publish';
import { ProblemAlert, Loading, Time } from '../components/ui';
import { kindBySlug, type KindDef } from '../kinds';
import { can } from '../roles';
import { NotFound } from './NotFound';

type StatusFilter = 'all' | 'published' | 'unpublished';

export function ObjectsPage() {
  const { slug } = useParams();
  const kind = kindBySlug(slug);
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const list = useList(kind?.collection ?? '', cursor);
  const me = useMe();
  if (!kind) {
    return <NotFound />;
  }
  const canWrite = can(me.data?.role, kind.writeRole);
  return (
    <section aria-labelledby="page-title">
      <div className="page-head">
        <h1 id="page-title">{kind.label}</h1>
        {canWrite && <Link className="btn btn-primary" to={`/objects/${kind.slug}/new`}>New {kind.singular}</Link>}
      </div>
      <p className="muted">
        {kind.intro} Lists show the live (published) state.
        {kind.publishable === true && ' Unpublished routes stay in the configuration, but gateways do not serve them.'}
        {' '}<Link to={`/docs#${kind.slug}`}>How to configure {kind.label.toLowerCase()}</Link>
      </p>
      <ProblemAlert error={list.error} />
      {list.isPending ? <Loading what={kind.label.toLowerCase()} />
        : <ObjectTable kind={kind} items={list.data?.items ?? []} canWrite={canWrite} />}
      <div className="actions">
        <button type="button" className="btn" disabled={cursors.length === 0}
          onClick={() => { setCursors(cursors.slice(0, -1)); }}>Previous page</button>
        <button type="button" className="btn" disabled={!list.data?.nextCursor}
          onClick={() => { if (list.data?.nextCursor) { setCursors([...cursors, list.data.nextCursor]); } }}>
          Next page
        </button>
      </div>
    </section>
  );
}

function ObjectTable({ kind, items, canWrite }: { kind: KindDef; items: StoredObject[]; canWrite: boolean }) {
  const publishable = kind.publishable === true;
  const active = useActiveChangeSet();
  const cs = useChangeSet(publishable ? active.id : undefined);
  const stage = useStage();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [done, setDone] = useState<string | undefined>();
  const stagedOf = (o: StoredObject): StagedOp | undefined => cs.data?.items.find((x) => x.key === o.key);
  const published = items.filter((o) => isPublished(o.spec)).length;
  const shown = !publishable || filter === 'all' ? items
    : items.filter((o) => isPublished(o.spec) === (filter === 'published'));
  const toggle = (o: StoredObject) => {
    const saved = savedVersion(o, stagedOf(o));
    if (active.id === undefined || saved === undefined) {
      return;
    }
    const next = !isPublished(saved.spec);
    setDone(undefined);
    stage.mutate({
      path: `${kind.collection}/${encodeURIComponent(o.id)}`, changeSet: active.id, ifMatch: o.etag,
      body: { spec: withPublished(saved.spec, next), ...(saved.tenantId ? { tenantId: saved.tenantId } : {}) },
    }, {
      onSuccess: () => {
        setDone(`Staged: ${kind.singular} ${o.id} ${next ? 'published' : 'unpublished'}. It takes effect when `
          + `“${cs.data?.title ?? active.id ?? ''}” is published.`);
      },
    });
  };
  const columns = kind.columns.length + 3 + (publishable ? 1 : 0) + (publishable && canWrite ? 1 : 0);
  return (
    <>
      {publishable && (
        <div className="toolbar">
          <div className="segmented" role="group" aria-label="Show">
            {([['all', `All ${items.length}`], ['published', `Published ${published}`],
              ['unpublished', `Unpublished ${items.length - published}`]] as const).map(([v, label]) => (
              <button key={v} type="button" className="btn btn-small" aria-pressed={filter === v}
                onClick={() => { setFilter(v); }}>{label}</button>
            ))}
          </div>
          {canWrite && active.id === undefined && (
            <p className="hint">Choose or create a change set in the top bar to publish or unpublish routes.</p>
          )}
        </div>
      )}
      {done && (
        <p className="alert alert-success" role="status">
          {done} <Link to={`/changesets/${active.id ?? ''}`}>Review the change set</Link>.
        </p>
      )}
      <ProblemAlert error={stage.error} />
      <table>
        <caption className="visually-hidden">{kind.label}</caption>
        <thead>
          <tr>
            <th scope="col">Name</th>
            {publishable && <th scope="col">Status</th>}
            {kind.columns.map((c) => <th scope="col" key={c.label}>{c.label}</th>)}
            {kind.tenant && <th scope="col">Tenant</th>}
            <th scope="col">Updated</th>
            {publishable && canWrite && <th scope="col"><span className="visually-hidden">Actions</span></th>}
          </tr>
        </thead>
        <tbody>
          {shown.length === 0 && (
            <tr><td colSpan={columns} className="muted">
              {items.length === 0 ? `No ${kind.label.toLowerCase()} yet.` : `No ${filter} ${kind.label.toLowerCase()}.`}
            </td></tr>
          )}
          {shown.map((o) => {
            const staged = stagedOf(o);
            const saved = savedVersion(o, staged);
            const now = saved === undefined ? undefined : isPublished(saved.spec);
            return (
              <tr key={o.key}>
                <th scope="row"><Link to={`/objects/${kind.slug}/${encodeURIComponent(o.id)}`}>{o.id}</Link></th>
                {publishable && (
                  <td>
                    <PublishBadge live={isPublished(o.spec)} staged={now} />
                    {staged?.action === 'DELETE' && <span className="badge badge-warn">deletion staged</span>}
                  </td>
                )}
                {kind.columns.map((c) => <td key={c.label}>{c.value(o)}</td>)}
                {kind.tenant && <td>{o.tenantId ?? ''}</td>}
                <td><Time at={o.updatedAt} />{o.updatedBy ? ` by ${o.updatedBy}` : ''}</td>
                {publishable && canWrite && (
                  <td className="cell-action">
                    <button type="button" className={now === false ? 'btn btn-small btn-ok' : 'btn btn-small btn-warn'}
                      disabled={active.id === undefined || now === undefined || stage.isPending}
                      aria-label={`${now === false ? 'Publish' : 'Unpublish'} ${o.id}`}
                      onClick={() => { toggle(o); }}>
                      {now === false ? 'Publish' : 'Unpublish'}
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
