import { Link } from 'react-router';
import { useChangeSets, useGateways, useHistory, useMe, useSummary } from '../api/hooks';
import type { GatewayNode, Summary } from '../api/types';
import { Loading, ProblemAlert, Time } from '../components/ui';
import { KINDS } from '../kinds';
import { can } from '../roles';

/** Tiles in the order shown; `extra` is the small line under the number. */
const TILES: { path: string; extra?: (s: Summary) => string }[] = [
  { path: 'routes', extra: (s) => `${s.routes.published} published · ${s.routes.unpublished} unpublished` },
  { path: 'services' },
  { path: 'upstreams', extra: (s) => `${s.upstreamTargets} target${s.upstreamTargets === 1 ? '' : 's'}` },
  { path: 'consumers', extra: (s) => `${s.counts.credentials ?? 0} API key${s.counts.credentials === 1 ? '' : 's'}` },
  { path: 'global-plugins' },
  { path: 'plugin-configs' },
  { path: 'policies/authz' },
  { path: 'policies/revoked-tokens' },
  { path: 'policies/cache-purge' },
  { path: 'certificates' },
];

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function Stat(p: { label: string; value: string; detail?: string | undefined; tone?: 'ok' | 'warn' | undefined;
  to?: string | undefined }) {
  const body = (
    <>
      <span className="stat-label">{p.label}</span>
      <span className="stat-value">{p.value}</span>
      {p.detail !== undefined && <span className={`stat-detail${p.tone ? ` tone-${p.tone}` : ''}`}>{p.detail}</span>}
    </>
  );
  return p.to === undefined ? <div className="stat">{body}</div> : <Link className="stat" to={p.to}>{body}</Link>;
}

function fleetLine(items: GatewayNode[], behind: number, rejected: number): string {
  if (items.length === 0) {
    return 'No gateway heartbeats';
  }
  return `${behind} behind · ${rejected} rejected config`;
}

export function DashboardPage() {
  const g = useGateways();
  const summary = useSummary();
  const history = useHistory();
  const sets = useChangeSets();
  const me = useMe();
  const items = g.data?.items ?? [];
  const behind = items.filter((n) => n.behind).length;
  const rejected = items.filter((n) => n.configError !== undefined && n.configError !== '').length;
  // Heartbeat states (WorkerStatus): every state but SYNCING and NO_CONFIG serves a snapshot.
  const serving = items.filter((n) => n.state === 'SERVING' || n.state === 'SERVING_STALE'
    || n.state === 'INVALID_CONFIG').length;
  const s = summary.data;
  const staged = (sets.data ?? []).reduce((n, cs) => n + cs.ops, 0);
  const plugins = Object.entries(s?.pluginUse ?? {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const allCurrent = items.length > 0 && behind === 0;
  return (
    <section aria-labelledby="page-title">
      <div className="page-head">
        <div>
          <h1 id="page-title">Dashboard</h1>
          <p className="muted">The live configuration the gateways serve. Gateway heartbeats refresh every 5 s.</p>
        </div>
        <div className="actions">
          {g.data && (
            <span className={allCurrent ? 'badge badge-ok' : 'badge badge-warn'} role="status">
              {allCurrent ? `All gateways on revision ${g.data.configRevision}`
                : items.length === 0 ? 'No gateways reporting' : plural(behind, 'gateway') + ' behind'}
            </span>
          )}
          {can(me.data?.role, 'editor') && <Link className="btn btn-primary" to="/objects/routes/new">New route</Link>}
        </div>
      </div>
      <ProblemAlert error={g.error ?? summary.error} />

      <h2 className="visually-hidden">Fleet</h2>
      <div className="stats stats-4">
        <Stat label="Gateway pods serving" value={g.data ? `${serving} / ${items.length}` : '…'} detail={fleetLine(items, behind, rejected)}
          tone={behind + rejected > 0 ? 'warn' : items.length > 0 ? 'ok' : undefined} />
        <Stat label="Config revision" value={g.data ? String(g.data.configRevision) : '…'}
          detail={s?.lastPublish ? undefined : 'Nothing published yet'} />
        <Stat label="Open change sets" value={sets.data ? String(sets.data.length) : '…'} to="/changesets"
          detail={sets.data ? `${plural(staged, 'staged edit')} not yet live` : undefined}
          tone={staged > 0 ? 'warn' : undefined} />
        <Stat label="Plugins in use" value={s ? String(plugins.length) : '…'} to="/plugins"
          detail={plugins.length > 0 ? plugins.slice(0, 3).map(([n, c]) => `${n} ${c}`).join(' · ') : undefined} />
      </div>
      {s?.lastPublish && (
        <p className="muted">
          Last publish <Link to={`/history/${s.lastPublish.seq}`}>#{s.lastPublish.seq}</Link>{' '}
          <Time at={s.lastPublish.publishedAt} />.
        </p>
      )}

      <h2>Configuration</h2>
      {summary.isPending ? <Loading what="configuration counts" /> : s && (
        <div className="stats stats-5">
          {TILES.map((t) => {
            const kind = KINDS.find((k) => k.collection === t.path);
            if (kind === undefined) {
              return null;
            }
            return <Stat key={t.path} label={kind.label} value={String(s.counts[t.path] ?? 0)}
              detail={t.extra?.(s)} to={`/objects/${kind.slug}`} />;
          })}
        </div>
      )}

      <div className="columns">
        <section aria-labelledby="pods-title" className="column-wide">
          <h2 id="pods-title">Gateway pods</h2>
          {g.isPending ? <Loading what="gateways" /> : (
            <div className="table-scroll">
              <table>
                <caption className="visually-hidden">Gateways</caption>
                <thead><tr><th scope="col">Gateway</th><th scope="col">State</th><th scope="col">Applied revision</th>
                  <th scope="col">Source</th><th scope="col">Status</th><th scope="col">Version</th></tr></thead>
                <tbody>
                  {items.length === 0 && <tr><td colSpan={6} className="muted">No gateway heartbeats.</td></tr>}
                  {items.map((n) => (
                    <tr key={n.gatewayId}>
                      <th scope="row">{n.gatewayId}</th>
                      <td>{n.state ?? ''}</td>
                      <td>{n.appliedRevision ?? ''}</td>
                      <td>{n.source ?? ''}</td>
                      <td>
                        {n.behind ? <span className="badge badge-warn">behind</span>
                          : <span className="badge badge-ok">up to date</span>}
                        {n.configError && <span className="config-error"> Rejected config: {n.configError}</span>}
                      </td>
                      <td>{n.version ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <section aria-labelledby="recent-title" className="column-narrow">
          <h2 id="recent-title">Recent publishes</h2>
          {history.isPending ? <Loading what="history" /> : (
            <ol className="feed">
              {(history.data ?? []).length === 0 && <li className="muted">Nothing published yet.</li>}
              {(history.data ?? []).slice(0, 5).map((h) => (
                <li key={h.seq}>
                  <Link to={`/history/${h.seq}`}>#{h.seq} {h.title}</Link>
                  <span className="muted"> {h.publishedBy} · <Time at={h.publishedAt} /> · {plural(h.ops, 'change')}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="callout">
            <strong>New here?</strong> <Link to="/docs#first-api">Expose your first API</Link>: upstream, service,
            route and plugins in five steps.
          </p>
        </section>
      </div>
    </section>
  );
}
