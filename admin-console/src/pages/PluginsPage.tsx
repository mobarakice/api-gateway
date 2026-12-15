import { usePlugins } from '../api/hooks';
import { DocsLink, Loading, ProblemAlert } from '../components/ui';

export function PluginsPage() {
  const plugins = usePlugins();
  return (
    <section aria-labelledby="page-title">
      <h1 id="page-title">Plugin catalog</h1>
      <ProblemAlert error={plugins.error} />
      {plugins.isPending ? <Loading what="plugins" /> : (
        <table>
          <caption className="visually-hidden">Plugins</caption>
          <thead><tr><th scope="col">Plugin</th><th scope="col">Description</th><th scope="col">Phases</th>
            <th scope="col">Priority</th><th scope="col">Version</th><th scope="col">Help</th></tr></thead>
          <tbody>
            {(plugins.data ?? []).map((p) => (
              <tr key={p.name}>
                <th scope="row">{p.name}{p.authenticates ? <span className="badge"> authenticates</span> : null}</th>
                <td>{p.description || p.title}</td>
                <td>{p.phases.join(', ')}</td>
                <td>{p.priority}</td>
                <td>{p.version}</td>
                <td><DocsLink topic={p.name} title={p.name} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
