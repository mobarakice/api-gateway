import type { ReactNode } from 'react';
import type { Json, JsonObject } from '../api/types';

export type DocGroup = 'Get started' | 'Tutorials' | 'Traffic' | 'Access' | 'Plugins' | 'Platform';

/** Sidebar order. Traffic, Access, Plugins and Platform mirror the console's side navigation. */
export const DOC_GROUPS: readonly DocGroup[] = ['Get started', 'Tutorials', 'Traffic', 'Access', 'Plugins', 'Platform'];

/** One setting. `path` is the dotted spec path ("healthCheck.active.path", "issuers[].audiences"). */
export interface FieldDoc {
  path: string;
  /** Plain words: text, whole number, yes / no, list of text, group of settings. */
  type: string;
  required?: boolean;
  /** Must equal the schema's `default`; `docs.test.ts` checks it. */
  default?: Json;
  /** Must equal the schema's `enum`; `docs.test.ts` checks it. */
  values?: readonly (string | number)[];
  meaning: ReactNode;
}

/** A sample that `docs.test.ts` validates against the topic's schema, so it can never go stale. */
export interface ExampleDoc {
  title: string;
  /** The spec (objects) or the plugin's `config`. */
  value: JsonObject;
  /** Object name shown in the JSON tab; leave out for plugins and Settings. */
  id?: string;
  /** A command that shows the effect. */
  curl?: string;
  note?: ReactNode;
}

export interface StepDoc {
  title: string;
  body: ReactNode;
}

export interface DocTopic {
  /** URL segment (`/docs/<id>`): a kind slug, `settings` or a plugin name. */
  id: string;
  title: string;
  group: DocGroup;
  /** Extra words the search box matches besides the title and field names. */
  keywords: string;
  /** One line for the overview page. */
  summary: string;
  /** Tutorials: rough time to finish, in minutes. */
  minutes?: number;
  /** Tutorials: the console role the reader needs. */
  role?: string;
  /** What it is. */
  intro: ReactNode;
  /** Which JSON Schema the fields and examples belong to. */
  schema?: { kind: 'object' | 'plugin'; name: string };
  fields?: readonly FieldDoc[];
  stepsHeading?: string;
  steps?: readonly StepDoc[];
  examples?: readonly ExampleDoc[];
  /** Anything after the example: tips, limits, related pages. */
  after?: ReactNode;
}

/** The JSON tab's text for an example. */
export function exampleJson(topic: DocTopic, ex: ExampleDoc): string {
  const doc: Json = topic.schema?.kind === 'plugin' ? { name: topic.id, config: ex.value }
    : ex.id !== undefined ? { id: ex.id, spec: ex.value } : ex.value;
  return JSON.stringify(doc, null, 2);
}
