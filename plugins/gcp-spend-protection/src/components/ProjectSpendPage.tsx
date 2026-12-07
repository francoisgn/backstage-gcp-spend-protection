/**
 * Self-service page `/gcp-spend` (issue #13, spec §5.1): the caller's projects with their month-to-date spend, the
 * threshold (marked when it is the environment default), a % bar, the pacing indicator, the cap badge, a 30-day
 * sparkline and the top 3 services; filters by environment, pacing and alert level; the budget sync state; the
 * caller's exception requests (issue #17). A 403 is explained; any other failure shows the error and a retry, never
 * stale rows (an empty or old list would be presented as the truth).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import {
  EmptyState,
  ShadowModeBadge,
  StatusChip,
} from '@gcp-backstage/backstage-plugin-gcp-core-react';
import { gcpSpendApiRef, GcpSpendApiError } from '../api/GcpSpendClient';
import type { MyRequest, ProjectSpend, SpendSettings } from '../api/types';
import { PolicyDrawer } from './PolicyDrawer';
import { Sparkline } from './Sparkline';
import {
  capBadge,
  filterProjects,
  formatMoney,
  percentOfThreshold,
  ProjectFilters,
  safeHref,
} from './view';

type Loaded = {
  settings: SpendSettings;
  projects: ProjectSpend[];
  requests: MyRequest[];
};
type State =
  | { kind: 'loading' }
  | { kind: 'forbidden'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: Loaded };

const PACING = ['ON_TRACK', 'AHEAD', 'WARNING', 'CRITICAL'];
const ALERTS = ['CRITICAL', 'WARNING', 'INFO', 'NONE'];

const ragOf = (indicator: string | undefined) => {
  if (indicator === 'CRITICAL') return 'red' as const;
  if (indicator === 'WARNING' || indicator === 'AHEAD') return 'amber' as const;
  if (indicator === 'ON_TRACK') return 'green' as const;
  return 'grey' as const;
};

export function ProjectSpendPage() {
  const api = useApi(gcpSpendApiRef);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [filters, setFilters] = useState<ProjectFilters>({});
  const [editing, setEditing] = useState<string>();

  /** `quiet`: keep the current rows on screen while reloading (after a save); a failure still replaces them. */
  // Only the latest load may set the state: an older one answering last would show stale rows.
  const latest = useRef(0);
  const load = useCallback(
    async (quiet = false) => {
      const seq = ++latest.current;
      if (!quiet) setState({ kind: 'loading' });
      try {
        const [settings, list, requests] = await Promise.all([
          api.getSettings(),
          api.listProjects(),
          api.listMyRequests(),
        ]);
        if (seq !== latest.current) return;
        setState({
          kind: 'ready',
          data: { settings, projects: list.projects, requests },
        });
      } catch (e) {
        if (seq !== latest.current) return;
        if (e instanceof GcpSpendApiError && e.status === 403) {
          setState({ kind: 'forbidden', message: e.message });
        } else {
          setState({
            kind: 'error',
            message:
              e instanceof GcpSpendApiError
                ? `${e.code}: ${e.message}`
                : 'The spend data could not be loaded.',
          });
        }
      }
    },
    [api],
  );

  useEffect(() => {
    load();
  }, [load]);

  const data = state.kind === 'ready' ? state.data : undefined;
  const environments = useMemo(
    () =>
      data
        ? [
            ...new Set(
              data.projects
                .map(p => p.environment)
                .filter((e): e is string => !!e),
            ),
          ].sort()
        : [],
    [data],
  );

  if (state.kind === 'loading') return <p>Loading spend data…</p>;
  if (state.kind === 'forbidden') {
    return (
      <EmptyState
        title="You are not allowed to see project spend"
        description={`Ask your Backstage administrator for the permission (${state.message}).`}
      />
    );
  }
  if (state.kind === 'error') {
    return (
      <div role="alert">
        <p>Spend data is unavailable right now. {state.message}</p>
        <button type="button" onClick={() => load()}>
          Retry
        </button>
      </div>
    );
  }

  const { settings, projects, requests } = state.data;
  const shown = filterProjects(projects, filters);
  const editingProject = projects.find(p => p.projectId === editing);
  const select = (
    label: string,
    key: keyof ProjectFilters,
    options: string[],
  ) => (
    <label style={{ marginRight: 16 }}>
      {label}{' '}
      <select
        value={filters[key] ?? ''}
        onChange={e =>
          setFilters({ ...filters, [key]: e.target.value || undefined })
        }
      >
        <option value="">All</option>
        {options.map(o => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <h1 style={{ margin: 0 }}>Project spend</h1>
        <ShadowModeBadge shadowMode={settings.shadowMode} />
        <button type="button" onClick={() => load()}>
          Refresh
        </button>
      </div>
      {projects.length === 0 ? (
        <EmptyState
          title="No project to show"
          description="You have no Google Cloud project with spend data yet, or the billing export has not been read."
        />
      ) : (
        <>
          <div style={{ margin: '16px 0' }}>
            {select('Environment', 'environment', environments)}
            {select('Pacing', 'pacing', PACING)}
            {select('Alert level', 'alertLevel', ALERTS)}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th align="left">Project</th>
                <th align="right">Month to date</th>
                <th align="right">Threshold</th>
                <th align="left">Used</th>
                <th align="left">Pacing</th>
                <th align="left">Cap</th>
                <th align="left">Last 30 days</th>
                <th align="left">Top services</th>
                <th align="left">Budget</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map(p => (
                <ProjectRow
                  key={p.projectId}
                  project={p}
                  settings={settings}
                  onConfigure={() => setEditing(p.projectId)}
                />
              ))}
            </tbody>
          </table>
        </>
      )}
      <MyRequests requests={requests} />
      {editingProject && (
        <PolicyDrawer
          project={editingProject}
          settings={settings}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            load(true);
          }}
        />
      )}
    </div>
  );
}

function ProjectRow(props: {
  project: ProjectSpend;
  settings: SpendSettings;
  onConfigure: () => void;
}) {
  const { project: p, settings } = props;
  const currency = p.policy?.currency ?? settings.currency;
  const pct = percentOfThreshold(p);
  const sync = p.budgetSync;
  return (
    <tr>
      <th scope="row" align="left">
        {p.displayName}
        <div style={{ fontSize: 12, opacity: 0.7 }}>
          {p.projectId}
          {p.environment ? ` · ${p.environment}` : ''}
        </div>
      </th>
      <td align="right">{formatMoney(p.monthToDateNetCost, currency)}</td>
      <td align="right">
        {p.effectiveThreshold === null
          ? '—'
          : formatMoney(p.effectiveThreshold, currency)}
        {p.thresholdIsDefault && (
          <div style={{ fontSize: 12, opacity: 0.7 }}>environment default</div>
        )}
      </td>
      <td>
        {pct === null ? (
          '—'
        ) : (
          <div
            role="progressbar"
            aria-label={`${Math.round(pct)}% of the threshold`}
            aria-valuenow={Math.round(pct)}
            aria-valuemin={0}
            aria-valuemax={100}
            style={{ width: 80, height: 8, background: '#333' }}
          >
            <div
              style={{
                width: `${Math.min(pct, 100)}%`,
                height: 8,
                background: pct >= 100 ? '#D93025' : '#F29900',
              }}
            />
          </div>
        )}
      </td>
      <td>
        {p.pacing ? (
          <StatusChip
            status={ragOf(p.pacing.indicator)}
            label={p.pacing.indicator}
          />
        ) : (
          '—'
        )}
        {p.alertLevel && (
          <div style={{ fontSize: 12 }}>
            {p.openAlerts} open alert{p.openAlerts === 1 ? '' : 's'} (
            {p.alertLevel})
          </div>
        )}
      </td>
      <td>
        {capBadge(p, settings.shadowMode)}
        {p.policy?.isCapped && <div style={{ fontSize: 12 }}>capped</div>}
      </td>
      <td>
        <Sparkline points={p.dailySpend} label={p.displayName} />
      </td>
      <td>
        <ol style={{ margin: 0, paddingLeft: 16 }}>
          {p.topServices.map(s => (
            <li key={s.serviceId}>
              {s.description ?? s.serviceId}: {formatMoney(s.netCost, currency)}
            </li>
          ))}
        </ol>
      </td>
      <td>
        {sync &&
          (safeHref(sync.changeRequestUrl) ? (
            <a
              href={safeHref(sync.changeRequestUrl)}
              target="_blank"
              rel="noreferrer"
            >
              {sync.status}
            </a>
          ) : (
            <span>{sync.status}</span>
          ))}
        {sync?.lastError && (
          <div style={{ fontSize: 12 }}>{sync.lastError}</div>
        )}
        {p.pendingRequest && (
          <div style={{ fontSize: 12 }}>
            Exception request pending (
            {formatMoney(p.pendingRequest.requestedThreshold, currency)})
          </div>
        )}
      </td>
      <td>
        {p.accessLevel !== 'read' && (
          <button
            type="button"
            onClick={props.onConfigure}
            aria-label={`Configure ${p.displayName}`}
          >
            Configure
          </button>
        )}
      </td>
    </tr>
  );
}

function MyRequests(props: { requests: MyRequest[] }) {
  return (
    <section aria-label="My requests" style={{ marginTop: 32 }}>
      <h2>My requests</h2>
      {props.requests.length === 0 ? (
        <p>You have no exception request.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th align="left">Project</th>
              <th align="right">Requested</th>
              <th align="left">Status</th>
              <th align="left">Decision</th>
            </tr>
          </thead>
          <tbody>
            {props.requests.map(r => (
              <tr key={r.id}>
                <td>{r.projectId}</td>
                <td align="right">
                  {r.requestedThreshold} ({r.requestedCapMode})
                </td>
                <td>{r.status}</td>
                <td>{r.decisionReason ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
