import { mockServices } from '@backstage/backend-test-utils';
import { createSimulatedProjectAccessResolver } from '@belayline/backstage-plugin-gcp-core-node';
import {
  DEFAULT_GROWTH_CONFIG,
  DEFAULT_PACING_CONFIG,
  gcpSpendAdminManagePermission,
  gcpSpendProjectReadPermission,
} from '@belayline/backstage-plugin-gcp-spend-protection-common';
import express from 'express';
import request from 'supertest';
import type { ProjectPolicy, StoredAlert } from '../store/SpendStore';
import { createProjectsRouter, ProjectsRouterDeps } from './projectsRouter';

const now = new Date('2026-11-16T12:00:00Z'); // half of November elapsed

const projects = [
  {
    projectId: 'demo-project-001',
    displayName: 'Project A',
    environment: 'env-a',
    labels: {},
    grants: [{ principal: 'team-a@example.com', level: 'configure' as const }],
  },
  {
    projectId: 'demo-project-002',
    displayName: 'Project B',
    labels: {},
    grants: [{ principal: 'team-a@example.com', level: 'read' as const }],
  },
  {
    projectId: 'demo-project-003',
    displayName: 'Project C',
    labels: {},
    grants: [{ principal: 'team-c@example.com', level: 'admin' as const }],
  },
];

const policy = (
  projectId: string,
  monthlyThreshold: number,
): ProjectPolicy => ({
  projectId,
  environment: null,
  monthlyThreshold,
  currency: 'EUR',
  capMode: 'SOFT',
  hardCapMarginPct: null,
  enforcementProvider: null,
  pacingEnabled: true,
  pacingConfig: null,
  budgetResourceName: null,
  isCapped: false,
  cappedAt: null,
  updatedBy: 'owner@example.com',
  updatedAt: now,
});

function setup(
  opts: {
    allowed?: string[];
    email?: string;
    groups?: string[];
    resolverDown?: boolean;
  } = {},
) {
  const allowed = new Set(opts.allowed ?? [gcpSpendProjectReadPermission.name]);
  const resolver = createSimulatedProjectAccessResolver({
    projects,
    everyoneReads: false,
  });
  const daily: Record<string, Array<{ usageDate: string; netCost: number }>> = {
    'demo-project-001': [
      { usageDate: '2026-10-31', netCost: 999 },
      { usageDate: '2026-11-01', netCost: 300 },
      { usageDate: '2026-11-15', netCost: 450 },
    ],
  };
  const alerts: Array<Partial<StoredAlert>> = [
    { id: 1, projectId: 'demo-project-001', status: 'OPEN' },
    { id: 2, projectId: 'demo-project-001', status: 'ACKNOWLEDGED' },
  ];
  const deps: ProjectsRouterDeps = {
    logger: mockServices.logger.mock(),
    now: () => now,
    pacing: DEFAULT_PACING_CONFIG,
    access: {
      async identify() {
        return {
          email: opts.email ?? 'dev@example.com',
          groups: opts.groups ?? ['team-a@example.com'],
        };
      },
      async isAllowed(_req, permission) {
        return allowed.has(permission.name);
      },
    },
    projects: {
      listUserProjects: async (...args) => {
        if (opts.resolverDown) throw new Error('upstream down');
        return resolver.listUserProjects(...args);
      },
      checkProjectAccess: async (...args) => {
        if (opts.resolverDown) throw new Error('upstream down');
        return resolver.checkProjectAccess(...args);
      },
    },
    store: {
      async listPolicies(ids?: string[]) {
        return [
          policy('demo-project-001', 1000),
          policy('demo-project-003', 50),
        ].filter(p => !ids || ids.includes(p.projectId));
      },
      async dailyCosts(projectId: string, from: string, to: string) {
        return (daily[projectId] ?? []).filter(
          d => d.usageDate >= from && d.usageDate <= to,
        );
      },
      async listAlerts(filter = {}) {
        return alerts.filter(
          a =>
            (!filter.projectIds || filter.projectIds.includes(a.projectId!)) &&
            (!filter.status || filter.status.includes(a.status!)),
        ) as StoredAlert[];
      },
      async knownProjectIds() {
        return ['demo-project-001', 'demo-project-003', 'demo-project-orphan'];
      },
    },
  };
  void DEFAULT_GROWTH_CONFIG;
  const app = express();
  app.use(createProjectsRouter(deps));
  return { app, deps };
}

describe('GET /v1/projects', () => {
  it('lists exactly the projects gcp-core grants to the caller, enriched', async () => {
    const { app } = setup();
    const res = await request(app).get('/v1/projects');
    expect(res.status).toBe(200);
    expect(res.body.periodKey).toBe('2026-11');
    expect(res.body.projects.map((p: any) => p.projectId)).toEqual([
      'demo-project-001',
      'demo-project-002',
    ]);
    const a = res.body.projects[0];
    expect(a).toMatchObject({
      displayName: 'Project A',
      environment: 'env-a',
      accessLevel: 'configure',
      monthToDateNetCost: 750,
      openAlerts: 2,
      policy: { monthlyThreshold: 1000, capMode: 'SOFT', currency: 'EUR' },
    });
    // 75 % of the threshold spent at 50 % of the month: ahead of the straight line.
    expect(a.pacing.indicator).not.toBe('ON_TRACK');
    const b = res.body.projects[1];
    expect(b).toMatchObject({
      accessLevel: 'read',
      monthToDateNetCost: 0,
      openAlerts: 0,
      policy: null,
      pacing: null,
    });
  });

  it('lists every known project to an admin', async () => {
    const { app } = setup({
      allowed: [
        gcpSpendProjectReadPermission.name,
        gcpSpendAdminManagePermission.name,
      ],
    });
    const res = await request(app).get('/v1/projects');
    expect(res.status).toBe(200);
    expect(res.body.projects.map((p: any) => p.projectId)).toEqual([
      'demo-project-001',
      'demo-project-002',
      'demo-project-003',
      'demo-project-orphan',
    ]);
    expect(
      res.body.projects.find((p: any) => p.projectId === 'demo-project-orphan'),
    ).toMatchObject({
      accessLevel: 'admin',
      displayName: 'demo-project-orphan',
    });
  });

  it('refuses a caller without gcp.spend.project.read with 403', async () => {
    const { app } = setup({ allowed: [] });
    const res = await request(app).get('/v1/projects');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('answers 503 when the gcp-core resolver fails, never an empty list', async () => {
    const { app } = setup({ resolverDown: true });
    const res = await request(app).get('/v1/projects');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('UPSTREAM_UNAVAILABLE');
    expect(res.body.projects).toBeUndefined();
  });
});

describe('GET /v1/projects/:projectId', () => {
  it('returns a project in scope', async () => {
    const { app } = setup();
    const res = await request(app).get('/v1/projects/demo-project-001');
    expect(res.status).toBe(200);
    expect(res.body.project).toMatchObject({
      projectId: 'demo-project-001',
      openAlerts: 2,
    });
  });

  it('answers 404 for a project outside the scope (no existence leak)', async () => {
    const { app } = setup();
    const outside = await request(app).get('/v1/projects/demo-project-003');
    const missing = await request(app).get('/v1/projects/demo-project-404');
    expect(outside.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(outside.body).toEqual(missing.body);
  });

  it('answers 403 without the read permission and 503 when the resolver fails', async () => {
    expect(
      (
        await request(setup({ allowed: [] }).app).get(
          '/v1/projects/demo-project-001',
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await request(setup({ resolverDown: true }).app).get(
          '/v1/projects/demo-project-001',
        )
      ).status,
    ).toBe(503);
  });
});
