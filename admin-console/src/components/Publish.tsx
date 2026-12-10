import type { Json, JsonObject, StagedOp, StoredObject } from '../api/types';
import { isObject } from '../schema/model';

/** A route serves traffic unless its spec says `enabled: false` (ADR 0029). */
export function isPublished(spec: Json | undefined): boolean {
  return !(isObject(spec) && spec.enabled === false);
}

/** The latest saved version of an object: the active change set's staged PUT, else the live one. */
export function savedVersion(live: StoredObject | undefined, staged: StagedOp | undefined):
  { spec: JsonObject; tenantId: string | undefined } | undefined {
  if (staged?.action === 'DELETE') {
    return undefined;
  }
  if (staged?.action === 'PUT' && isObject(staged.value)) {
    const v = staged.value;
    return { spec: isObject(v.spec) ? v.spec : {}, tenantId: typeof v.tenantId === 'string' ? v.tenantId : undefined };
  }
  return live === undefined ? undefined : { spec: live.spec, tenantId: live.tenantId };
}

/** `spec` with `enabled` set; published routes drop the field, since true is the default. */
export function withPublished(spec: JsonObject, published: boolean): JsonObject {
  const rest = Object.fromEntries(Object.entries(spec).filter(([k]) => k !== 'enabled'));
  return published ? rest : { ...rest, enabled: false };
}

/** The status badge: what gateways serve now, and what the active change set will change it to. */
export function PublishBadge(p: { live: boolean | undefined; staged: boolean | undefined }) {
  const now = p.live ?? p.staged ?? true;
  return (
    <span className="publish-state">
      <span className={now ? 'badge badge-ok' : 'badge badge-off'}>{now ? 'Published' : 'Unpublished'}</span>
      {p.staged !== undefined && p.staged !== now && (
        <span className="badge badge-warn">{p.staged ? 'publish staged' : 'unpublish staged'}</span>
      )}
      {p.live === undefined && <span className="badge badge-warn">new, staged</span>}
    </span>
  );
}
