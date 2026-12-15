import { lazy, Suspense } from 'react';
import { ChunkBoundary } from '../components/ui';
import type { JsonEditorProps } from './JsonEditor';

// CodeMirror is loaded on first use, so pages without a JSON editor do not download it.
const Impl = lazy(() => import('./JsonEditor'));

export function LazyJsonEditor(p: JsonEditorProps) {
  return (
    <ChunkBoundary what="JSON editor">
      <Suspense fallback={<p role="status" className="field-wide">Loading the JSON editor…</p>}>
        <Impl {...p} />
      </Suspense>
    </ChunkBoundary>
  );
}
