import { useMemo, useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client';
import { specErrors } from '../api/errors';
import { useChangeSet, useList, useMe, useObject, useStage } from '../api/hooks';
import type { Json, JsonObject, StagedOp, StoredObject } from '../api/types';
import { useActiveChangeSet } from '../components/ActiveChangeSet';
import { TextInput } from '../components/fields';
import { NewChangeSetDialog } from '../components/Layout';
import { Dialog, DocsLink, ErrorSummary, Loading, ProblemAlert, Time } from '../components/ui';
import { isPublished, PublishBadge, savedVersion, withPublished } from '../components/Publish';
import { ObjectForm, PluginSelect } from '../forms/ObjectForm';
import { docValue, ObjectJsonEditor } from '../forms/ObjectJsonEditor';
import { kindBySlug, type KindDef } from '../kinds';
import { can } from '../roles';
import { isObject } from '../schema/model';
import { JwtRevokeInput } from '../revoke/JwtRevokeInput';
import { Credentials } from './Credentials';
import { NotFound } from './NotFound';

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A global plugin's ID is its plugin name: offer the plugins that have no global entry yet. */
function GlobalPluginIdSelect(p: { collection: string; value: string | undefined; errors: string[] | undefined;
  disabled: boolean; onChange: (v: string | undefined) => void }) {
  const existing = useList(p.collection, undefined, 500);
  const taken = useMemo(() => (existing.data?.items ?? []).map((o) => o.id), [existing.data]);
  return (
    <PluginSelect label="Plugin" value={p.value} errors={p.errors} disabled={p.disabled} exclude={taken}
      hint="The global plugin's ID is the plugin name; plugins already configured globally are not listed."
      onChange={p.onChange} />
  );
}

function StageBanner({ canWrite, role }: { canWrite: boolean; role: string | undefined }) {
  const active = useActiveChangeSet();
  const cs = useChangeSet(active.id);
  const [open, setOpen] = useState(false);
  if (!canWrite) {
    return <p className="alert alert-info">Read only: the {role ?? 'current'} role cannot change this.</p>;
  }
  if (active.id === undefined || cs.isError) {
    return (
      <div className="alert alert-info">
        <p>Select or create a change set to edit.</p>
        <button type="button" className="btn btn-small" onClick={() => { setOpen(true); }}>New change set</button>
        <NewChangeSetDialog open={open} onClose={() => { setOpen(false); }} />
      </div>
    );
  }
  return (
    <p className="alert alert-info">
      Staging into <Link to={`/changesets/${active.id}`}>{cs.data?.title ?? active.id}</Link>.
    </p>
  );
}

interface EditorProps {
  kind: KindDef;
  apiPath: string | undefined;
  key_: string | undefined;
  id: string | undefined;
  isNew: boolean;
  onCreated?: (id: string) => void;
  /** Singletons (settings) may not exist yet; editing then creates them. */
  allowMissing?: boolean;
}

/** Loads the live object and any version staged in the active change set, then shows the form. */
export function ObjectEditor(p: EditorProps) {
  const live = useObject(p.isNew ? undefined : p.apiPath);
  const active = useActiveChangeSet();
  const cs = useChangeSet(active.id);
  if (!p.isNew && (live.isPending || (active.id !== undefined && cs.isPending))) {
    return <Loading what={p.kind.singular} />;
  }
  if (live.isError) {
    return <ProblemAlert error={live.error} />;
  }
  const staged = cs.data?.items.find((o) => o.key === p.key_);
  if (!p.isNew && live.data === null && !staged && !p.allowMissing) {
    return <NotFound what={`${p.kind.singular} ${p.id ?? ''}`} />;
  }
  // Start from the staged version when this change set already edits the object.
  const source: unknown = staged?.action === 'PUT' ? staged.value : live.data;
  const env = isObject(source as JsonObject) ? source as Partial<StoredObject> : undefined;
  const initialSpec = p.isNew ? {} : isObject(env?.spec) ? env.spec : {};
  const initialTenant = typeof env?.tenantId === 'string' ? env.tenantId : undefined;
  return (
    <EditorForm {...p} live={live.data ?? undefined} stagedOp={staged} initialSpec={initialSpec}
      initialTenant={initialTenant} />
  );
}

function EditorForm(p: EditorProps & { live: StoredObject | undefined; stagedOp: StagedOp | undefined;
  initialSpec: JsonObject; initialTenant: string | undefined }) {
  const { kind, live } = p;
  const staged = p.stagedOp?.action;
  const me = useMe();
  const canWrite = can(me.data?.role, kind.writeRole);
  const active = useActiveChangeSet();
  const stage = useStage();
  const [newId, setNewId] = useState<string | undefined>();
  const [spec, setSpec] = useState<JsonObject>(p.initialSpec);
  const [tenantId, setTenantId] = useState<string | undefined>(p.initialTenant);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [done, setDone] = useState<string | undefined>();
  const [localErrors, setLocalErrors] = useState(new Map<string, string[]>());
  const [jwtError, setJwtError] = useState<string | undefined>();
  const [view, setView] = useState<'form' | 'json'>('form');
  const [jsonInvalid, setJsonInvalid] = useState(false);
  /** The JSON view's document as last emitted by the editor (kept so typing is never reformatted). */
  const [jsonRaw, setJsonRaw] = useState<Json | undefined>();
  const [jsonId, setJsonId] = useState<string | undefined>();
  const [switchRefused, setSwitchRefused] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const fromJwt = p.isNew && kind.idFromJwt === true;

  const id = p.isNew ? newId : p.id;
  const key = p.isNew ? (newId ? `${kind.collection}/${newId}` : undefined) : p.key_;
  const serverErrors = useMemo(() => {
    const e = stage.error instanceof ApiError ? stage.error.problem.errors : undefined;
    return specErrors(e, key);
  }, [stage.error, key]);
  const errors = useMemo(() => new Map([...serverErrors, ...localErrors]), [serverErrors, localErrors]);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    setAttempted(true);
    const local = new Map<string, string[]>();
    if (view === 'json' && jsonInvalid) {
      local.set('', ['the JSON is not a valid object with a "spec" object: fix it before staging']);
    }
    if (view === 'json' && !p.isNew && jsonId !== p.id) {
      local.set('id', ['the name cannot be changed: create a new object instead']);
    }
    if (fromJwt) {
      if (newId === undefined) {
        local.set('token', [jwtError ?? 'required: paste the JWT to revoke']);
      }
    } else if (p.isNew && (newId === undefined || !ID_PATTERN.test(newId))) {
      local.set('id', ['required: a name of letters, digits, ".", "_" or "-", starting with a letter or digit (max 128)']);
    }
    setLocalErrors(local);
    if (local.size > 0 || active.id === undefined || id === undefined) {
      return;
    }
    stage.mutate({
      path: p.isNew ? `${kind.collection}/${encodeURIComponent(id)}` : p.apiPath ?? '',
      changeSet: active.id, ifMatch: live?.etag,
      body: { spec, ...(tenantId ? { tenantId } : {}) },
    }, {
      onSuccess: () => {
        setDone(`Staged ${kind.singular} ${id}.`);
        if (p.isNew) {
          p.onCreated?.(id);
        }
      },
    });
  };
  const saved = savedVersion(live, p.stagedOp);
  const savedPublished = saved === undefined ? undefined : isPublished(saved.spec);
  const publishable = kind.publishable === true && !p.isNew && live !== undefined;
  /** Stages the route as the editor shows it, published or not; like any edit it goes live with the change set. */
  const togglePublished = () => {
    if (active.id === undefined || p.apiPath === undefined || savedPublished === undefined || jsonInvalid) {
      return;
    }
    const next = !savedPublished;
    const nextSpec = withPublished(spec, next);
    setLocalErrors(new Map());
    stage.mutate({
      path: p.apiPath, changeSet: active.id, ifMatch: live?.etag,
      body: { spec: nextSpec, ...(tenantId ? { tenantId } : {}) },
    }, {
      onSuccess: () => {
        setSpec(nextSpec);
        if (view === 'json') {
          setJsonRaw(docValue(kind, { id, tenantId, spec: nextSpec }));
        }
        setDone(`Staged: ${kind.singular} ${id ?? ''} ${next ? 'published' : 'unpublished'}`
          + `${next ? '' : '; gateways keep serving it until the change set is published'}.`);
      },
    });
  };
  const remove = () => {
    if (active.id === undefined || p.apiPath === undefined) {
      return;
    }
    stage.mutate({ path: p.apiPath, changeSet: active.id, ifMatch: live?.etag }, {
      onSuccess: () => {
        setConfirmDelete(false);
        setDone(`Staged deletion of ${kind.singular} ${id ?? ''}.`);
      },
    });
  };
  const disabled = !canWrite || active.id === undefined || stage.isPending;
  const fieldErrors = stage.error instanceof ApiError && (stage.error.problem.errors?.length ?? 0) > 0;
  // Name and tenant sit in the same grid as the spec's fields.
  const idFields = (
    <>
      {p.isNew && !fromJwt && kind.idIsPlugin === true && (
        <GlobalPluginIdSelect collection={kind.collection} value={newId} errors={errors.get('id')}
          disabled={disabled} onChange={(v) => { setNewId(v); setSpec({}); }} />
      )}
      {p.isNew && !fromJwt && kind.idIsPlugin !== true && (
        <TextInput label="Name" required value={newId} errors={errors.get('id')} placeholder="e.g. orders-api"
          disabled={disabled} maxLength={128} onChange={setNewId}
          hint="Unique within this collection; it cannot be changed later." />
      )}
      {kind.tenant && (
        <TextInput label="Tenant" value={tenantId} errors={errors.get('tenantId')} disabled={disabled}
          placeholder="Optional" hint="Tenant-scoped objects are isolated from other tenants."
          onChange={setTenantId} />
      )}
    </>
  );
  return (
    <>
      <div className="object-bar">
        {publishable && <PublishBadge live={isPublished(live.spec)} staged={savedPublished} />}
        {live && (
          <span className="muted">
            Updated <Time at={live.updatedAt} />{live.updatedBy ? ` by ${live.updatedBy}` : ''}
          </span>
        )}
        {!fromJwt && (
          <div className="segmented" role="group" aria-label="Edit as">
            <button type="button" className="seg" aria-pressed={view === 'form'}
              onClick={() => {
                if (jsonInvalid) {
                  setSwitchRefused(true);
                  return;
                }
                setView('form');
              }}>Form</button>
            <button type="button" className="seg" aria-pressed={view === 'json'}
              onClick={() => {
                setSwitchRefused(false);
                if (view !== 'json') {
                  setJsonRaw(docValue(kind, { id, tenantId, spec }));
                  setJsonId(id);
                }
                setView('json');
              }}>JSON</button>
          </div>
        )}
      </div>
      <StageBanner canWrite={canWrite} role={me.data?.role} />
      {staged && (
        <p className="alert alert-warn">
          This change set already stages a {staged === 'PUT' ? 'change to' : 'deletion of'} this object.
          {staged === 'PUT' ? ' The editor shows the staged version.' : ''}
        </p>
      )}
      <ErrorSummary errors={errors} />
      {!fieldErrors && <ProblemAlert error={stage.error} />}
      {done && (
        <p className="alert alert-success" role="status">
          {done} <Link to={`/changesets/${active.id ?? ''}`}>Review the change set</Link>.
        </p>
      )}
      <form onSubmit={submit} noValidate>
        {switchRefused && jsonInvalid && (
          <p className="alert alert-warn" role="alert">Fix the JSON before switching to the form.</p>
        )}
        {view === 'form' && (
          <div className="card">
            {fromJwt && (
              <JwtRevokeInput disabled={disabled} errors={errors.get('token') ?? (jwtError ? [jwtError] : undefined)}
                onChange={(d, err) => {
                  setNewId(d?.id);
                  setSpec(d?.spec ?? {});
                  setJwtError(err);
                  setLocalErrors(new Map());
                  setDone(undefined);
                }} />
            )}
            {fromJwt ? (kind.tenant && <div className="schema-form">{idFields}</div>) : (
              <ObjectForm kind={kind} id={id} spec={spec} errors={errors} disabled={disabled} attempted={attempted}
                leading={idFields} onChange={(s) => { setSpec(s); setDone(undefined); }} />
            )}
          </div>
        )}
        {!fromJwt && view === 'json' && (
          <ObjectJsonEditor kind={kind} isNew={p.isNew} value={jsonRaw} errors={errors} disabled={disabled}
            onChange={(raw, doc, valid) => {
              if (valid) {
                setJsonRaw(raw);
              }
              setJsonInvalid(doc === undefined);
              if (doc !== undefined) {
                setSpec(doc.spec);
                setTenantId(kind.tenant ? doc.tenantId : undefined);
                if (p.isNew) {
                  setNewId(doc.id);
                } else {
                  setJsonId(doc.id);
                }
                setSwitchRefused(false);
              }
              setDone(undefined);
            }} />
        )}
        {canWrite && (
          <div className="actions form-actions">
            <button type="submit" className="btn btn-primary" disabled={disabled}>Stage {kind.singular}</button>
            <Link className="btn" to={`/objects/${kind.slug}`}>Cancel</Link>
            <span className="spacer" />
            {publishable && savedPublished !== undefined && (
              <button type="button" className="btn" disabled={disabled || jsonInvalid} onClick={togglePublished}>
                {savedPublished ? 'Unpublish' : 'Publish'}
              </button>
            )}
            {!p.isNew && live && (
              <button type="button" className="btn btn-danger-ghost" disabled={disabled}
                onClick={() => { setConfirmDelete(true); }}>Stage deletion</button>
            )}
          </div>
        )}
      </form>
      <Dialog open={confirmDelete} title={`Delete ${kind.singular} ${id ?? ''}?`}
        onClose={() => { setConfirmDelete(false); }}>
        <p>The deletion is staged in your change set; gateways keep the object until it is published.</p>
        <div className="actions">
          <button type="button" className="btn btn-danger" onClick={remove} disabled={stage.isPending}>
            Stage deletion
          </button>
          <button type="button" className="btn" onClick={() => { setConfirmDelete(false); }}>Cancel</button>
        </div>
      </Dialog>
    </>
  );
}

export function ObjectPage() {
  const { slug, id } = useParams();
  const kind = kindBySlug(slug);
  const navigate = useNavigate();
  if (!kind) {
    return <NotFound />;
  }
  const isNew = id === undefined;
  const apiPath = isNew ? undefined : `${kind.collection}/${encodeURIComponent(id)}`;
  return (
    <section aria-labelledby="page-title">
      <p className="crumbs">
        <Link to={`/objects/${kind.slug}`}><span aria-hidden="true">‹ </span>{kind.label}</Link>
        {' '}<DocsLink topic={kind.slug} title={kind.label} />
      </p>
      <h1 id="page-title">{isNew ? `New ${kind.singular}` : `${kind.singular[0]?.toUpperCase() ?? ''}${kind.singular.slice(1)} ${id}`}</h1>
      <ObjectEditor key={`${kind.slug}/${id ?? ''}`} kind={kind} apiPath={apiPath} isNew={isNew} id={id}
        key_={isNew ? undefined : `${kind.collection}/${id}`}
        onCreated={(newId) => { void navigate(`/objects/${kind.slug}/${encodeURIComponent(newId)}`, { replace: true }); }} />
      {kind.slug === 'consumers' && !isNew && <Credentials consumerId={id} />}
    </section>
  );
}
