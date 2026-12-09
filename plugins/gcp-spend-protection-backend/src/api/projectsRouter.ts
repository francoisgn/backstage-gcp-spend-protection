/**
 * Project list and detail routes (spec §6.2 `GET /projects`, §3.1 scoping through gcp-core). A caller sees the
 * projects the gcp-core resolver grants them at `read` or higher; `gcp.spend.admin.manage` sees every project the
 * plugin knows. A project outside the caller's scope answers 404, like a missing one (no existence leak). A resolver
 * failure answers 503: an empty list would be presented as the truth. `PUT /v1/projects/:projectId/policy` applies a
 * change through the guardrail engine: within policy it is saved and audited, above the ceiling it becomes the
 * project's pending exception request.
 */
import { errorSummary } from '../util/errorSummary';
import { LoggerService } from '@backstage/backend-plugin-api';
import type { BasicPermission } from '@backstage/plugin-permission-common';
import {
  GcpCoreError,
  ProjectAccessLevel,
  ScopedGcpProject,
  toErrorBody,
} from '@gcp-backstage/backstage-plugin-gcp-core-common';
import type { GcpProjectAccessResolver } from '@gcp-backstage/backstage-plugin-gcp-core-node';
import {
  EnvironmentPolicy,
  evaluatePacing,
  evaluatePolicyChange,
  gcpSpendAdminManagePermission,
  gcpSpendProjectConfigurePermission,
  gcpSpendProjectReadPermission,
  monthProgress,
  PacingConfig,
} from '@gcp-backstage/backstage-plugin-gcp-spend-protection-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
import type { OutboxStore } from '../store/OutboxStore';
import type { ProjectPolicy, SpendStore } from '../store/SpendStore';
import type { TransactionalWrites } from '../store/transactionalWrites';

/** Who calls, and what they may do; built from `httpAuth`, `userInfo`, the catalog and `permissions` in plugin.ts. */
export interface RequestAccess {
  identify(req: express.Request): Promise<{ email: string; groups: string[] }>;
  isAllowed(
    req: express.Request,
    permission: BasicPermission,
  ): Promise<boolean>;
}

export interface ProjectsRouterDeps {
  logger: LoggerService;
  now: () => Date;
  /** `gcpSpendProtection.currency`: set on a project's first policy (amounts are never converted). */
  currency?: string;
  pacing: PacingConfig;
  access: RequestAccess;
  projects: Pick<
    GcpProjectAccessResolver,
    'listUserProjects' | 'checkProjectAccess'
  >;
  store: Pick<
    SpendStore,
    | 'listPolicies'
    | 'dailyCosts'
    | 'listAlerts'
    | 'knownProjectIds'
    | 'getPolicy'
    | 'topServices'
    | 'listThresholdRequests'
  >;
  outbox: Pick<OutboxStore, 'budgetSyncStates'>;
  /** What the UI shows and guides with: the effective shadow mode, how budgets change, the enforcement provider. */
  settings: {
    shadowMode: boolean;
    mutationMode: 'api' | 'gitops';
    enforcementProvider: string;
  };
  /** Every state change and its audit row, in one database transaction. */
  writes: TransactionalWrites;
  /** `gcpSpendProtection.environments`: ceilings and allowed cap modes per environment. */
  environments: Readonly<Record<string, EnvironmentPolicy>>;
}

const policyBodySchema = z.object({
  monthlyThreshold: z.number().finite().positive(),
  capMode: z.enum(['SOFT', 'HARD']),
  hardCapMarginPct: z.number().int().optional(),
  hardCapConfirmed: z.boolean().optional(),
  justification: z.string().max(2000).optional(),
  pacingEnabled: z.boolean().optional(),
});

export interface ProjectSummary {
  projectId: string;
  displayName: string;
  environment: string | null;
  accessLevel: ProjectAccessLevel;
  policy: {
    monthlyThreshold: number;
    currency: string | null;
    capMode: ProjectPolicy['capMode'];
    pacingEnabled: boolean;
    isCapped: boolean;
  } | null;
  monthToDateNetCost: number;
  pacing: {
    indicator: string;
    alert: boolean;
    spendRatio: number;
    elapsedRatio: number;
  } | null;
  openAlerts: number;
  /** Highest severity among open and acknowledged alerts. */
  alertLevel: 'CRITICAL' | 'WARNING' | 'INFO' | null;
  /** The policy's threshold, else the environment default; null when neither exists. */
  effectiveThreshold: number | null;
  thresholdIsDefault: boolean;
  hardCapMarginPct: number | null;
  /** The last 30 complete days (UTC), zero-filled, oldest first. */
  dailySpend: Array<{ date: string; netCost: number }>;
  topServices: Array<{
    serviceId: string;
    description: string | null;
    netCost: number;
  }>;
  budgetSync: {
    status: string;
    lastError: string | null;
    changeRequestUrl: string | null;
  } | null;
  pendingRequest: {
    id: number;
    requestedThreshold: number;
    requestedCapMode: string;
    requesterEmail: string;
    createdAt: string;
  } | null;
}

const SEVERITY_RANK = { INFO: 1, WARNING: 2, CRITICAL: 3 } as const;

const DAY = 86_400_000;

const sendError = (
  res: express.Response,
  status: number,
  code: string,
  message: string,
) => res.status(status).json({ error: { code, message } });

class ResolverUnavailable extends Error {}

export function createProjectsRouter(deps: ProjectsRouterDeps): express.Router {
  const router = Router();
  router.use(express.json({ limit: '64kb' }));

  async function scopedProjects(req: express.Request) {
    return (await scope(req)).projects;
  }

  async function scope(req: express.Request): Promise<{
    who: { email: string; groups: string[] };
    isAdmin: boolean;
    projects: ScopedGcpProject[];
  }> {
    const who = await deps.access.identify(req);
    let granted: ScopedGcpProject[];
    try {
      granted = await deps.projects.listUserProjects(
        who.email,
        who.groups,
        'read',
      );
    } catch (e) {
      deps.logger.warn(`gcp-core project resolver failed: ${errorSummary(e)}`);
      throw new ResolverUnavailable();
    }
    if (!(await deps.access.isAllowed(req, gcpSpendAdminManagePermission))) {
      return { who, isAdmin: false, projects: granted };
    }
    const byId = new Map(granted.map(p => [p.projectId, p]));
    for (const id of await deps.store.knownProjectIds()) {
      const known = byId.get(id);
      byId.set(
        id,
        known
          ? { ...known, accessLevel: 'admin' }
          : {
              projectId: id,
              displayName: id,
              labels: {},
              accessLevel: 'admin',
              accessSource: 'gcp-spend-protection-admin',
            },
      );
    }
    return { who, isAdmin: true, projects: [...byId.values()] };
  }

  async function summarize(list: ScopedGcpProject[]) {
    const now = deps.now();
    const progress = monthProgress(now);
    const from = `${progress.periodKey}-01`;
    const to = new Date(Math.floor(now.getTime() / DAY) * DAY)
      .toISOString()
      .slice(0, 10);
    const ids = list.map(p => p.projectId);
    const policies = new Map(
      (ids.length ? await deps.store.listPolicies(ids) : []).map(p => [
        p.projectId,
        p,
      ]),
    );
    const open = ids.length
      ? await deps.store.listAlerts({
          projectIds: ids,
          status: ['OPEN', 'ACKNOWLEDGED'],
        })
      : [];
    const todayMs = Math.floor(now.getTime() / DAY) * DAY;
    const sparkFrom = new Date(todayMs - 30 * DAY).toISOString().slice(0, 10);
    const top = ids.length ? await deps.store.topServices(ids) : {};
    const syncs = new Map(
      (ids.length ? await deps.outbox.budgetSyncStates(ids) : []).map(b => [
        b.projectId,
        b,
      ]),
    );
    const pending = new Map(
      (ids.length
        ? await deps.store.listThresholdRequests({
            projectIds: ids,
            status: ['PENDING'],
          })
        : []
      ).map(r => [r.projectId, r]),
    );
    const summaries: ProjectSummary[] = [];
    for (const p of [...list].sort((a, b) =>
      a.projectId.localeCompare(b.projectId),
    )) {
      const policy = policies.get(p.projectId);
      const costs = await deps.store.dailyCosts(
        p.projectId,
        sparkFrom < from ? sparkFrom : from,
        to,
      );
      const mtd = costs
        .filter(d => d.usageDate >= from && d.usageDate <= to)
        .reduce((s, d) => s + d.netCost, 0);
      const byDate = new Map<string, number>();
      for (const d of costs) {
        byDate.set(d.usageDate, (byDate.get(d.usageDate) ?? 0) + d.netCost);
      }
      const dailySpend = Array.from({ length: 30 }, (_, i) => {
        const date = new Date(todayMs - (30 - i) * DAY)
          .toISOString()
          .slice(0, 10);
        return { date, netCost: byDate.get(date) ?? 0 };
      });
      const projectAlerts = open.filter(a => a.projectId === p.projectId);
      let alertLevel: ProjectSummary['alertLevel'] = null;
      for (const a of projectAlerts) {
        const sev = a.severity as keyof typeof SEVERITY_RANK;
        if (!alertLevel || SEVERITY_RANK[sev] > SEVERITY_RANK[alertLevel]) {
          alertLevel = sev;
        }
      }
      const environmentName = p.environment ?? policy?.environment ?? null;
      const envDefault = environmentName
        ? deps.environments[environmentName]?.defaultThreshold
        : undefined;
      const sync = syncs.get(p.projectId);
      const req = pending.get(p.projectId);
      let pacing: ProjectSummary['pacing'] = null;
      if (policy) {
        const r = evaluatePacing({
          now,
          monthToDateNetCost: mtd,
          monthlyThreshold: policy.monthlyThreshold,
          config: {
            ...deps.pacing,
            ...(policy.pacingConfig ?? {}),
            enabled: deps.pacing.enabled && policy.pacingEnabled,
          },
        });
        if (r.ok) {
          pacing = {
            indicator: r.indicator,
            alert: r.alert,
            spendRatio: r.spendRatio,
            elapsedRatio: r.elapsedRatio,
          };
        }
      }
      summaries.push({
        projectId: p.projectId,
        displayName: p.displayName,
        environment: environmentName,
        accessLevel: p.accessLevel,
        policy: policy
          ? {
              monthlyThreshold: policy.monthlyThreshold,
              currency: policy.currency,
              capMode: policy.capMode,
              pacingEnabled: policy.pacingEnabled,
              isCapped: policy.isCapped ?? false,
            }
          : null,
        monthToDateNetCost: mtd,
        pacing,
        openAlerts: projectAlerts.length,
        alertLevel,
        effectiveThreshold: policy?.monthlyThreshold ?? envDefault ?? null,
        thresholdIsDefault: !policy && envDefault !== undefined,
        hardCapMarginPct: policy?.hardCapMarginPct ?? null,
        dailySpend,
        topServices: top[p.projectId] ?? [],
        budgetSync: sync
          ? {
              status: sync.status,
              lastError: sync.lastError,
              changeRequestUrl: sync.changeRequest?.url ?? null,
            }
          : null,
        pendingRequest: req
          ? {
              id: req.id,
              requestedThreshold: req.requestedThreshold,
              requestedCapMode: req.requestedCapMode,
              requesterEmail: req.requesterEmail,
              createdAt: req.createdAt.toISOString(),
            }
          : null,
      });
    }
    return { periodKey: progress.periodKey, summaries };
  }

  async function guarded(
    req: express.Request,
    res: express.Response,
    fn: () => Promise<void>,
  ) {
    try {
      if (!(await deps.access.isAllowed(req, gcpSpendProjectReadPermission))) {
        sendError(res, 403, 'FORBIDDEN', 'gcp.spend.project.read is required');
        return;
      }
      await fn();
    } catch (e) {
      // gcp-core errors (e.g. UNAUTHENTICATED: no catalog e-mail) carry their status and a safe envelope.
      if (e instanceof GcpCoreError) {
        res.status(e.status).json(toErrorBody(e));
        return;
      }
      if (e instanceof ResolverUnavailable) {
        sendError(
          res,
          503,
          'UPSTREAM_UNAVAILABLE',
          'the project access resolver is unavailable; retry later',
        );
        return;
      }
      throw e;
    }
  }

  router.get('/v1/projects', (req, res) =>
    guarded(req, res, async () => {
      const { periodKey, summaries } = await summarize(
        await scopedProjects(req),
      );
      res.json({ periodKey, projects: summaries });
    }),
  );

  router.get('/v1/settings', (req, res) =>
    guarded(req, res, async () => {
      res.json({
        ...deps.settings,
        currency: deps.currency ?? null,
        // The permission PUT /policy decides on (above the ceiling, hard_admin_only): the UI offers what the backend applies.
        canManage: await deps.access.isAllowed(
          req,
          gcpSpendAdminManagePermission,
        ),
        environments: deps.environments,
      });
    }),
  );

  router.get('/v1/requests', (req, res) =>
    guarded(req, res, async () => {
      const who = await deps.access.identify(req);
      const mine = await deps.store.listThresholdRequests({
        requesterEmail: who.email,
      });
      res.json({
        requests: mine
          .sort((a, b) => b.id - a.id)
          .map(r => ({
            id: r.id,
            projectId: r.projectId,
            requestedThreshold: r.requestedThreshold,
            requestedCapMode: r.requestedCapMode,
            requestedMarginPct: r.requestedMarginPct,
            justification: r.justification,
            status: r.status,
            decisionReason: r.decisionReason,
            createdAt: r.createdAt.toISOString(),
            decidedAt: r.decidedAt?.toISOString() ?? null,
          })),
      });
    }),
  );

  router.get('/v1/projects/:projectId', (req, res) =>
    guarded(req, res, async () => {
      const project = (await scopedProjects(req)).find(
        p => p.projectId === req.params.projectId,
      );
      if (!project) {
        sendError(res, 404, 'NOT_FOUND', 'project not found');
        return;
      }
      const { periodKey, summaries } = await summarize([project]);
      res.json({ periodKey, project: summaries[0] });
    }),
  );

  router.put('/v1/projects/:projectId/policy', (req, res) =>
    guarded(req, res, async () => {
      if (
        !(await deps.access.isAllowed(req, gcpSpendProjectConfigurePermission))
      ) {
        sendError(
          res,
          403,
          'FORBIDDEN',
          'gcp.spend.project.configure is required',
        );
        return;
      }
      const { who, isAdmin, projects } = await scope(req);
      const projectId = req.params.projectId;
      const project = projects.find(p => p.projectId === projectId);
      if (!project) {
        sendError(res, 404, 'NOT_FOUND', 'project not found');
        return;
      }
      if (!isAdmin && project.accessLevel === 'read') {
        sendError(
          res,
          403,
          'FORBIDDEN',
          'configure access to this project is required',
        );
        return;
      }
      const body = policyBodySchema.safeParse(req.body);
      if (!body.success) {
        sendError(res, 400, 'INVALID_REQUEST', 'invalid policy body');
        return;
      }
      const current = await deps.store.getPolicy(projectId);
      const environment = project.environment ?? current?.environment ?? '';
      const decision = evaluatePolicyChange({
        environments: deps.environments,
        request: { ...body.data, environment },
        isAdmin,
      });
      if (decision.outcome === 'reject') {
        res.status(422).json({
          error: {
            code: 'POLICY_REJECTED',
            message: `the policy change is refused: ${decision.error}`,
            details: { reason: decision.error },
          },
        });
        return;
      }
      const now = deps.now();
      if (decision.outcome === 'exception') {
        const justification = body.data.justification!.trim();
        const created = await deps.writes(async tx => {
          const r = await tx.store.createThresholdRequest({
            projectId,
            requesterEmail: who.email,
            requestedThreshold: body.data.monthlyThreshold,
            requestedCapMode: body.data.capMode,
            requestedMarginPct: decision.hardCapMarginPct,
            justification,
            createdAt: now,
          });
          if (r.conflict) return r; // nothing changed, nothing to audit
          await tx.audit.append({
            actor: who.email,
            action: 'threshold_request.create',
            target: projectId,
            reason: justification,
            dryRun: false,
            details: {
              requestId: r.id,
              updatedPending: r.updated,
              requestedThreshold: body.data.monthlyThreshold,
              ceiling: decision.ceiling,
            },
          });
          return r;
        });
        if (created.conflict) {
          // One pending request per project, and another requester's is never overwritten (FinOps decides it).
          res.status(409).json({
            error: {
              code: 'REQUEST_PENDING',
              message:
                'another exception request is pending for this project; FinOps decides it first',
              details: { requestId: created.id },
            },
          });
          return;
        }
        res.status(202).json({
          outcome: 'exception_requested',
          requestId: created.id,
          ceiling: decision.ceiling,
        });
        return;
      }
      const next: ProjectPolicy = {
        projectId,
        environment: environment || null,
        monthlyThreshold: body.data.monthlyThreshold,
        currency: current?.currency ?? deps.currency ?? null,
        capMode: body.data.capMode,
        hardCapMarginPct: decision.hardCapMarginPct,
        enforcementProvider: current?.enforcementProvider ?? null,
        pacingEnabled:
          body.data.pacingEnabled ?? current?.pacingEnabled ?? true,
        pacingConfig: current?.pacingConfig ?? null,
        budgetResourceName: current?.budgetResourceName ?? null,
        isCapped: current?.isCapped ?? false,
        cappedAt: current?.cappedAt ?? null,
        updatedBy: who.email,
        updatedAt: now,
      };
      await deps.writes(async tx => {
        await tx.store.upsertPolicy(next);
        await tx.outbox.queueBudgetSync(projectId, now);
        await tx.audit.append({
          actor: who.email,
          action: 'policy.update',
          target: projectId,
          dryRun: false,
          details: {
            before: current
              ? {
                  monthlyThreshold: current.monthlyThreshold,
                  capMode: current.capMode,
                  hardCapMarginPct: current.hardCapMarginPct,
                  pacingEnabled: current.pacingEnabled,
                }
              : null,
            after: {
              monthlyThreshold: next.monthlyThreshold,
              capMode: next.capMode,
              hardCapMarginPct: next.hardCapMarginPct,
              pacingEnabled: next.pacingEnabled,
            },
          },
        });
      });
      res.json({ outcome: 'applied', policy: next, budgetSync: 'PENDING' });
    }),
  );

  return router;
}
