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
} from '@belayline/backstage-plugin-gcp-core-common';
import type { GcpProjectAccessResolver } from '@belayline/backstage-plugin-gcp-core-node';
import {
  EnvironmentPolicy,
  evaluatePacing,
  evaluatePolicyChange,
  gcpSpendAdminManagePermission,
  gcpSpendProjectConfigurePermission,
  gcpSpendProjectReadPermission,
  monthProgress,
  PacingConfig,
} from '@belayline/backstage-plugin-gcp-spend-protection-common';
import express from 'express';
import Router from 'express-promise-router';
import { z } from 'zod';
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
  >;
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
}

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
    const summaries: ProjectSummary[] = [];
    for (const p of [...list].sort((a, b) =>
      a.projectId.localeCompare(b.projectId),
    )) {
      const policy = policies.get(p.projectId);
      const mtd = (await deps.store.dailyCosts(p.projectId, from, to)).reduce(
        (s, d) => s + d.netCost,
        0,
      );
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
        environment: p.environment ?? policy?.environment ?? null,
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
        openAlerts: open.filter(a => a.projectId === p.projectId).length,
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
