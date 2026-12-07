/**
 * Configuration drawer of one project (issue #14, spec §4.1–§4.2): threshold, cap mode limited by the environment,
 * hard-cap margin with its impact warning and explicit confirmation, pacing alerts, and a justification above the
 * self-service ceiling, which turns the save into an exception request for FinOps (issue #17). The backend re-checks
 * every guardrail; its refusal (422) is shown next to the field, a pending request (409) is explained.
 */
import { useId, useState } from 'react';
import { useApi } from '@backstage/frontend-plugin-api';
import { hardCapAmount } from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';
import { gcpSpendApiRef, GcpSpendApiError } from '../api/GcpSpendClient';
import type { PolicyChange, ProjectSpend, SpendSettings } from '../api/types';
import { formatMoney, guardrailMessage, hardCapImpact } from './view';

type Result = { kind: 'ok' | 'error'; text: string };

export function PolicyDrawer(props: {
  project: ProjectSpend;
  settings: SpendSettings;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { project, settings } = props;
  const api = useApi(gcpSpendApiRef);
  const titleId = useId();
  const env = project.environment
    ? settings.environments[project.environment]
    : undefined;
  const currency = project.policy?.currency ?? settings.currency;
  const money = (v: number) => formatMoney(v, currency);

  const [threshold, setThreshold] = useState(
    String(
      project.policy?.monthlyThreshold ?? project.effectiveThreshold ?? '',
    ),
  );
  const [capMode, setCapMode] = useState<'SOFT' | 'HARD'>(
    project.policy?.capMode ?? 'SOFT',
  );
  const [margin, setMargin] = useState(
    String(project.hardCapMarginPct ?? env?.defaultHardCapMarginPct ?? 0),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [pacing, setPacing] = useState(project.policy?.pacingEnabled ?? true);
  const [justification, setJustification] = useState('');
  const [fieldError, setFieldError] = useState<string>();
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);

  // Same rule as the backend (evaluatePolicyChange): FinOps is the holder of gcp.spend.admin.manage, not a project
  // admin in gcp-core.
  const isFinOps = settings.canManage === true;
  const hardAllowed =
    env?.allowedCapModes === 'soft_or_hard' ||
    (env?.allowedCapModes === 'hard_admin_only' && isFinOps);
  const amount = Number(threshold);
  const marginPct = Number(margin);
  const aboveCeiling =
    !!env && !isFinOps && amount > env.maxSelfServiceThreshold;
  const hard = capMode === 'HARD';
  const valid =
    !!env &&
    threshold.trim() !== '' &&
    Number.isFinite(amount) &&
    amount > 0 &&
    (!hard || (confirmed && Number.isInteger(marginPct) && marginPct >= 0)) &&
    (!aboveCeiling || justification.trim() !== '');

  async function save() {
    setBusy(true);
    setFieldError(undefined);
    setResult(undefined);
    const change: PolicyChange = {
      monthlyThreshold: amount,
      capMode,
      ...(hard ? { hardCapMarginPct: marginPct, hardCapConfirmed: true } : {}),
      ...(aboveCeiling ? { justification: justification.trim() } : {}),
      pacingEnabled: pacing,
    };
    try {
      const r = await api.updatePolicy(project.projectId, change);
      setResult(
        r.outcome === 'applied'
          ? {
              kind: 'ok',
              text: settings.shadowMode
                ? 'Saved. Shadow mode: the budget change is recorded, not applied.'
                : 'Saved. The budget is being synced.',
            }
          : {
              kind: 'ok',
              text: `Exception request #${
                r.requestId
              } sent to FinOps (self-service ceiling ${money(r.ceiling)}).`,
            },
      );
      props.onSaved();
    } catch (e) {
      if (e instanceof GcpSpendApiError && e.status === 422) {
        setFieldError(guardrailMessage(String(e.details?.reason ?? e.code)));
      } else if (e instanceof GcpSpendApiError) {
        setResult({ kind: 'error', text: e.message });
      } else {
        setResult({ kind: 'error', text: 'The change could not be saved.' });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      style={{
        position: 'fixed',
        top: 0,
        right: 0,
        bottom: 0,
        width: 420,
        padding: 24,
        overflowY: 'auto',
        background: 'var(--gcp-suite-background, #121417)',
        color: 'var(--gcp-suite-text, #E6E6E6)',
        boxShadow: '-4px 0 16px rgba(0,0,0,0.4)',
      }}
    >
      <h2 id={titleId}>Spend policy of {project.displayName}</h2>
      {!env ? (
        <p>
          The environment of this project ({project.environment ?? 'none'}) has
          no policy in the configuration: ask FinOps.
        </p>
      ) : (
        <>
          <label style={{ display: 'block', marginTop: 12 }}>
            Monthly threshold
            <input
              type="number"
              min={0}
              step="any"
              value={threshold}
              onChange={e => setThreshold(e.target.value)}
              aria-describedby={`${titleId}-t`}
              style={{ display: 'block' }}
            />
          </label>
          <small id={`${titleId}-t`}>
            Self-service between {money(env.minSelfServiceThreshold)} and{' '}
            {money(env.maxSelfServiceThreshold)}.
          </small>
          {fieldError && (
            <p style={{ color: 'var(--gcp-suite-rag-red, #D93025)' }}>
              {fieldError}
            </p>
          )}
          {aboveCeiling && (
            <>
              <p>
                This amount is above the self-service ceiling: it becomes an
                exception request that FinOps decides.
              </p>
              <label style={{ display: 'block' }}>
                Justification
                <textarea
                  value={justification}
                  maxLength={2000}
                  onChange={e => setJustification(e.target.value)}
                  style={{ display: 'block', width: '100%' }}
                />
              </label>
            </>
          )}
          <label style={{ display: 'block', marginTop: 12 }}>
            Cap mode
            <select
              value={capMode}
              onChange={e => {
                setCapMode(e.target.value as 'SOFT' | 'HARD');
                setConfirmed(false);
              }}
              style={{ display: 'block' }}
            >
              <option value="SOFT">Soft (alerts only)</option>
              {hardAllowed && <option value="HARD">Hard (stops spend)</option>}
            </select>
          </label>
          {hard && (
            <>
              <label style={{ display: 'block', marginTop: 12 }}>
                Hard-cap margin (%)
                <input
                  type="number"
                  min={0}
                  max={env.maxHardCapMarginPct}
                  step={1}
                  value={margin}
                  onChange={e => {
                    setMargin(e.target.value);
                    setConfirmed(false);
                  }}
                  style={{ display: 'block' }}
                />
              </label>
              <div
                role="alert"
                style={{
                  marginTop: 12,
                  padding: 8,
                  border: '1px solid var(--gcp-suite-rag-red, #D93025)',
                }}
              >
                {hardCapImpact(
                  settings.enforcementProvider,
                  money(hardCapAmount(amount || 0, marginPct || 0)),
                )}
              </div>
              <label style={{ display: 'block', marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={e => setConfirmed(e.target.checked)}
                />{' '}
                I understand the impact of the hard cap.
              </label>
            </>
          )}
          <label style={{ display: 'block', marginTop: 12 }}>
            <input
              type="checkbox"
              checked={pacing}
              onChange={e => setPacing(e.target.checked)}
            />{' '}
            Pacing alerts
          </label>
        </>
      )}
      {result && (
        <p
          role={result.kind === 'ok' ? 'status' : 'alert'}
          style={{ marginTop: 12 }}
        >
          {result.text}
        </p>
      )}
      <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
        <button
          type="button"
          disabled={!valid || busy}
          onClick={() => {
            save();
          }}
        >
          {aboveCeiling ? 'Request exception' : 'Save'}
        </button>
        <button type="button" onClick={props.onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
