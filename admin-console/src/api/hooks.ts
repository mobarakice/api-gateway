import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useMemo } from 'react';
import type { AdminClient } from './client';
import type {
  AuditEvent, ChangeSet, ChangeSetSummary, DiffEntry, Gateways, HistoryEntry, HistorySummary, IssuedKey, JsonObject,
  Me, Page, PluginInfo, Published, Staged, StoredObject, Summary, Validation,
} from './types';

export const ClientContext = createContext<AdminClient | null>(null);

export function useClient(): AdminClient {
  const c = useContext(ClientContext);
  if (c === null) {
    throw new Error('useClient outside ClientContext');
  }
  return c;
}

export const keys = {
  me: ['me'] as const,
  plugins: ['plugins'] as const,
  schema: (name: string) => ['plugins', name, 'schema'] as const,
  kindSchema: (kind: string) => ['schemas', kind] as const,
  list: (collection: string, cursor?: string) => ['objects', collection, 'list', cursor ?? ''] as const,
  object: (path: string) => ['objects', 'item', path] as const,
  objects: ['objects'] as const,
  changeSets: ['changesets'] as const,
  changeSet: (id: string) => ['changesets', id] as const,
  diff: (id: string) => ['changesets', id, 'diff'] as const,
  history: ['history'] as const,
  entry: (seq: number) => ['history', seq] as const,
  gateways: ['gateways'] as const,
  summary: ['summary'] as const,
  audit: (before?: string) => ['audit', before ?? ''] as const,
};

export function useMe() {
  const c = useClient();
  return useQuery({ queryKey: keys.me, queryFn: async ({ signal }) => (await c.get<Me>('me', undefined, signal)).data,
    staleTime: 60_000 });
}

export function usePlugins() {
  const c = useClient();
  return useQuery({ queryKey: keys.plugins, staleTime: 300_000,
    queryFn: async ({ signal }) => (await c.get<Page<PluginInfo>>('plugins', undefined, signal)).data.items });
}

export function usePluginSchema(name: string | undefined) {
  const c = useClient();
  return useQuery({
    queryKey: keys.schema(name ?? ''), enabled: name !== undefined && name !== '', staleTime: 300_000,
    queryFn: async ({ signal }) => (await c.get<JsonObject>(`plugins/${encodeURIComponent(name ?? '')}/schema`,
      undefined, signal)).data,
  });
}

/** Every compiled-in plugin's config schema, by name (for the JSON editor's suggestions and checks). */
export function usePluginSchemas(enabled = true): ReadonlyMap<string, JsonObject> {
  const c = useClient();
  const plugins = usePlugins();
  const names = enabled ? (plugins.data ?? []).map((p) => p.name) : [];
  const results = useQueries({
    queries: names.map((name) => ({
      queryKey: keys.schema(name), staleTime: 300_000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => (await c.get<JsonObject>(
        `plugins/${encodeURIComponent(name)}/schema`, undefined, signal)).data,
    })),
  });
  const data = results.map((r) => r.data);
  const key = names.join(',') + data.map((d) => (d === undefined ? '0' : '1')).join('');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures names and which schemas arrived
  return useMemo(() => new Map(names.flatMap((n, i) => (data[i] === undefined ? [] : [[n, data[i]] as const]))), [key]);
}

/** The JSON Schema of an object kind ("route", "upstream", ...): forms, suggestions and client checks. */
export function useKindSchema(kind: string) {
  const c = useClient();
  return useQuery({
    queryKey: keys.kindSchema(kind), staleTime: Infinity,
    queryFn: async ({ signal }) => (await c.get<JsonObject>(`schemas/${encodeURIComponent(kind)}`, undefined,
      signal)).data,
  });
}

/** IDs a reference may name: live objects plus ones staged in the active change set, sorted. */
export function useRefIds(collection: string, activeChangeSet: string | undefined): readonly string[] {
  const live = useList(collection, undefined, 500);
  const cs = useChangeSet(activeChangeSet);
  return useMemo(() => {
    const out = new Set<string>();
    for (const o of live.data?.items ?? []) {
      out.add(o.id);
    }
    for (const op of cs.data?.items ?? []) {
      if (op.action === 'PUT' && op.key.startsWith(`${collection}/`)) {
        out.add(op.key.slice(collection.length + 1));
      }
    }
    return [...out].sort();
  }, [live.data, cs.data, collection]);
}

export function useList(collection: string, cursor?: string, limit = 100) {
  const c = useClient();
  return useQuery({
    queryKey: keys.list(collection, cursor), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => (await c.get<Page<StoredObject>>(collection, { limit, cursor }, signal)).data,
  });
}

/** One live object, or null when it does not exist (404). */
export function useObject(path: string | undefined) {
  const c = useClient();
  return useQuery({
    queryKey: keys.object(path ?? ''), enabled: path !== undefined,
    queryFn: async ({ signal }) => {
      try {
        return (await c.get<StoredObject>(path ?? '', undefined, signal)).data;
      } catch (e) {
        if (e instanceof Error && 'status' in e && (e as { status: number }).status === 404) {
          return null;
        }
        throw e;
      }
    },
  });
}

export function useChangeSets() {
  const c = useClient();
  return useQuery({ queryKey: keys.changeSets,
    queryFn: async ({ signal }) => (await c.get<Page<ChangeSetSummary>>('changesets', undefined, signal)).data.items });
}

export function useChangeSet(id: string | undefined) {
  const c = useClient();
  return useQuery({ queryKey: keys.changeSet(id ?? ''), enabled: id !== undefined,
    queryFn: async ({ signal }) => (await c.get<ChangeSet>(`changesets/${id ?? ''}`, undefined, signal)).data });
}

export function useDiff(id: string | undefined) {
  const c = useClient();
  return useQuery({ queryKey: keys.diff(id ?? ''), enabled: id !== undefined,
    queryFn: async ({ signal }) => (await c.get<Page<DiffEntry>>(`changesets/${id ?? ''}/diff`, undefined, signal))
      .data.items });
}

export function useHistory() {
  const c = useClient();
  return useQuery({ queryKey: keys.history,
    queryFn: async ({ signal }) => (await c.get<Page<HistorySummary>>('history', undefined, signal)).data.items });
}

export function useHistoryEntry(seq: number) {
  const c = useClient();
  return useQuery({ queryKey: keys.entry(seq),
    queryFn: async ({ signal }) => (await c.get<HistoryEntry>(`history/${seq}`, undefined, signal)).data });
}

export function useGateways() {
  const c = useClient();
  return useQuery({ queryKey: keys.gateways, refetchInterval: 5_000,
    queryFn: async ({ signal }) => (await c.get<Gateways>('gateways', undefined, signal)).data });
}

/** Live object counts (dashboard); refreshed with the gateway heartbeats. */
export function useSummary() {
  const c = useClient();
  return useQuery({ queryKey: keys.summary, refetchInterval: 15_000,
    queryFn: async ({ signal }) => (await c.get<Summary>('summary', undefined, signal)).data });
}

export function useAudit(before?: string) {
  const c = useClient();
  return useQuery({ queryKey: keys.audit(before), placeholderData: keepPreviousData,
    queryFn: async ({ signal }) => (await c.get<Page<AuditEvent> & { nextBefore?: string }>('audit',
      { limit: 50, before }, signal)).data });
}

// ------------------------------------------------------------------ mutations

function useInvalidate() {
  const qc = useQueryClient();
  return (changeSetId?: string) => {
    void qc.invalidateQueries({ queryKey: keys.changeSets });
    if (changeSetId !== undefined) {
      void qc.invalidateQueries({ queryKey: keys.changeSet(changeSetId) });
    }
  };
}

export function useCreateChangeSet() {
  const c = useClient();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (title: string) => (await c.request<ChangeSet>('POST', 'changesets', { body: { title } })).data,
    onSuccess: () => {
      inv();
    },
  });
}

export interface StageInput {
  path: string;
  changeSet: string;
  ifMatch?: string | undefined;
  body?: { spec: JsonObject; tenantId?: string } | undefined;
}

export function useStage() {
  const c = useClient();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (s: StageInput) => (await c.request<Staged>(s.body ? 'PUT' : 'DELETE', s.path, {
      body: s.body, ifMatch: s.ifMatch, query: { changeset: s.changeSet },
    })).data,
    onSuccess: (_d, s) => {
      inv(s.changeSet);
    },
  });
}

export function useIssueKey() {
  const c = useClient();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (s: { consumerId: string; changeSet: string; tenantId?: string | undefined }) =>
      (await c.request<IssuedKey>('POST', `consumers/${s.consumerId}/credentials`, {
        body: { type: 'api-key', ...(s.tenantId ? { tenantId: s.tenantId } : {}) }, query: { changeset: s.changeSet },
      })).data,
    onSuccess: (_d, s) => {
      inv(s.changeSet);
    },
  });
}

export function useUnstage(changeSet: string) {
  const c = useClient();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (key: string) =>
      (await c.request<ChangeSet>('DELETE', `changesets/${changeSet}/ops`, { query: { key } })).data,
    onSuccess: () => {
      inv(changeSet);
    },
  });
}

export function useDiscard() {
  const c = useClient();
  const inv = useInvalidate();
  return useMutation({
    mutationFn: async (s: { id: string; etag: string }) => {
      await c.request<null>('DELETE', `changesets/${s.id}`, { ifMatch: s.etag });
    },
    onSuccess: () => {
      inv();
    },
  });
}

export function useValidate(changeSet: string) {
  const c = useClient();
  return useMutation({
    mutationFn: async () => (await c.request<Validation>('POST', `changesets/${changeSet}/validate`)).data,
  });
}

function usePublished() {
  const qc = useQueryClient();
  return () => {
    for (const k of [keys.objects, keys.changeSets, keys.history, keys.gateways, keys.summary]) {
      void qc.invalidateQueries({ queryKey: k });
    }
  };
}

export function usePublish() {
  const c = useClient();
  const done = usePublished();
  return useMutation({
    mutationFn: async (s: { id: string; etag: string }) =>
      (await c.request<Published>('POST', `changesets/${s.id}/publish`, { ifMatch: s.etag })).data,
    onSuccess: done,
  });
}

export function useRollback() {
  const c = useClient();
  const done = usePublished();
  return useMutation({
    mutationFn: async (seq: number) => (await c.request<Published>('POST', `history/${seq}/rollback`)).data,
    onSuccess: done,
  });
}
