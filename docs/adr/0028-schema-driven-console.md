# 0028 Schema-driven console: object schemas, compact forms, JSON editor

- Status: Accepted (2026-12-09)
- Amends: [0022](0022-admin-console.md) (console forms; adds a third-party editor)

## Context
The console edited only a hand-picked subset of each object's fields (`admin-console/src/kinds.ts`).
Everything else (upstream `pool`, `healthCheck`, `circuitBreaker`, TLS; route and service `timeouts` and `retries`;
authz `subjects` and `condition`; most settings) sat in a free-text "Other fields (JSON)" box, with no names,
defaults or ranges. Forms took one row per field, so a route or upstream needed a lot of scrolling, and the new
object's key was labelled "ID".

Plugins already had JSON Schemas served by the control plane, and the console renders forms from them. Core
objects had none: their rules live in `ConfigDecoder` (field names, defaults) and `ConfigValidator` (ranges).

## Options
1. **Keep hand-written field lists in the console** and add the missing fields there. That would be a third
   copy of the model (decoder, docs, console) with nothing to keep it in step. Rejected.
2. **Generate schemas from the Java records.** The records don't carry defaults, ranges or descriptions (the
   decoder and validator do), and generating them would need reflection or an annotation processor. Rejected.
3. **Hand-written JSON Schemas per object kind in `config-model`, with a drift test against the decoder.**
   *Chosen.*

For the editor:

1. **Monaco.** Large, loads web workers, and its CSP needs (`blob:` workers, injected styles) conflict with the
   console's policy. Rejected.
2. **A textarea with our own suggestion list.** No dependency, but no highlighting, folding or bracket handling,
   and a custom accessible listbox to maintain. Rejected.
3. **CodeMirror 6** (`@codemirror/*`, `@lezer/*`, MIT). *Chosen.* It has no `eval` and no HTML parsing, an
   accessible completion listbox, and a small core. We write the schema logic ourselves and do not use
   `codemirror-json-schema` (it pulls in a validator stack we have not reviewed).

## Decision
- **Object schemas:** `config-model/src/main/resources/schemas/objects/{route,service,upstream,consumer,
  plugin-config,global-plugin,authz-policy,revoked-token,cache-purge,certificate,settings}.json` (2020-12,
  self-contained, local `$defs` only). They give every spec field a title, description, `default` and range.
  The control plane serves them at `GET /admin/v1/schemas/{kind}`. They are for the UI only: the decoder and
  validator stay the authority, and the dry run still decides.
- **Drift guard:** `ConfigDecoder`'s accepted-field sets are named constants. `ObjectSchemasTest` (JVM and
  `nativeTest`) checks four things:
  - every object node of every schema lists exactly those fields;
  - writing every schema default out decodes to the same record as leaving it out;
  - every `enum` value decodes;
  - the shared `$defs` (timeouts, retries, plugin ref) are identical in every file.

  The certificate schema is compared with the control plane's `Envelopes.CERT_FIELDS` in `AdminApiTest`.
- **`x-presence: true`** marks optional objects whose presence turns a feature on (`retries`, `circuitBreaker`,
  `healthCheck.active` and `.passive`). The form shows an "Enable …" checkbox for them. Pruning keeps `{}`
  there; before this it was dropped, which silently switched a default-only feature off.
- **`x-widget: "json"`** marks nodes a form cannot express (recursive authz conditions). The console edits
  them in the JSON editor.
- **`x-placeholder`** (amendment, 2026-12-10) is the short text shown inside an empty control, such as
  `api.example.com` for route hosts. Without it the form uses the first `examples` entry, then the `default` (lists:
  one value per line). Forms show only the label and this placeholder. The `description`, default and range are
  still attached to the control through `aria-describedby`, but they are visually hidden, so they reach screen
  readers without filling the page with hint text. List pages carry no intro text or "How to configure" links; the
  docs are in the side menu.
- **Forms:** every kind's form is rendered from its schema. A few paths use custom controls: references with
  suggested names, upstream targets, plugin chains, plugin configs. Nested objects are collapsible groups with
  a one-line summary, and enum arrays (methods, retry conditions) are checkbox groups. Client-side schema
  errors show as the user types. "Required" errors wait until the first attempt to stage.
- **Variants** (amendment, 2026-12-14): a `oneOf`/`anyOf` with no `type` beside it, whose branches are fixed values
  (`enum`/`const`) or form-editable schemas, renders as a "Mode" dropdown plus the chosen branch's fields at the
  same path. Examples are `request-transform.path` (prefix, template or regex) and `cache.query` (`all`, `ignore` or a list).
  Branch `title`s label the options. A branch that is a single object property, such as `regex`, shows that object's
  fields directly. A stored value that fits no branch stays in the JSON editor. Enum arrays of numbers, such as
  `cache.statuses`, are checkbox groups like string enum arrays. `oneOf` placed next to a `type` (jwt, header-blocker)
  is unchanged.
- **JSON view:** every object editor has a **Form | JSON** switch over the same spec. The editor suggests
  property names (type, default, description), values (default first, enum values, booleans, known
  names of services/upstreams/routes/plugin configs) and plugin configs from the plugin's own schema. It
  marks schema and server errors on the text and lists them below it. It never captures Tab.
- **Compact layout:** the console has a single, denser layout. Forms use as many columns as fit, and
  multi-line controls, groups and lists take a whole row. Targets stay at least 24 × 24 px (WCAG 2.2 AA
  2.5.8).
- **Naming:** the new-object field is labelled "Name" (it is still the immutable key and keeps the ID rule),
  and lists show a "Name" column.

### CSP
The policy (`style-src 'self'`, `img-src 'self'`, `require-trusted-types-for 'script'`) was checked in
headless Chromium before the editor was built:

- In the document, CodeMirror's style-mod injects a `<style>` element, which `style-src 'self'` blocks. The
  editor then renders unstyled and its popups misbehave.
- In a **shadow root**, style-mod uses constructable stylesheets (`adoptedStyleSheets`), which CSP does not
  govern. So the editor is mounted in an open shadow root. The label, hint and error list are rendered into
  the same root (a React portal), so `aria-labelledby` and `aria-describedby` resolve. The console's
  stylesheet is adopted there as well.
- The lint theme draws its marks with `data:` SVG images, which `img-src 'self'` refuses. Our theme replaces
  them with CSS (a wavy underline).

- Chrome's own editing code adds inline `style` attributes when it replaces a selection itself. It does this when
  text is inserted over highlighted spans by IME commit, dictation, autocorrect or `execCommand`, but not when the
  user types or pastes. It copies the spans' `background-color`, `color` or `text-decoration` onto the merged line,
  and `style-src-attr` blocks the attribute. Two measures prevent it:
  - A `beforeinput` handler applies selection-replacing `insertText` as an editor transaction, through the same
    input handlers, so bracket wrapping and completion still work.
  - Marks on text spans (matched brackets, lint ranges) use `outline` and `box-shadow`, which Chrome does not
    copy.

With these in place there are no violations and no Trusted Types errors. The e2e suite records violations on every
page and fails on any.

## Consequences
- **Bundle:** the main chunk grows from 126.4 to 128.9 KB gzipped (forms, schema model). CodeMirror and the
  editor logic are a separate 130.7 KB gzipped chunk, loaded only when a JSON editor first opens
  (`React.lazy`).
- **Requests:** a form fetches its kind's schema once (`staleTime: Infinity`). The JSON view also fetches
  plugin schemas and the name lists it suggests from (cached like the other lists).
- **Gateway:** no change. The schema files are in `config-model`'s jar but are not registered as Native
  Image resources for the gateway, so they don't enter its binary. The control plane registers
  `schemas/objects/*.json` in its reachability metadata.
- **Maintenance:** a new or changed field needs its schema entry. If that is forgotten, `ObjectSchemasTest`
  fails the build. Ranges are not cross-checked against `ConfigValidator`, but the server still enforces them,
  and the field's error appears on the form.
- **Security:** no new trust. Schemas are public metadata (any authenticated role may read them), and the
  editor builds every popup with `textContent`.
