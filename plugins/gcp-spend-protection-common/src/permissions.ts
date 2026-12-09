import { createPermission } from '@backstage/plugin-permission-common';

/** View spend and thresholds of projects where gcp-core grants `read` or higher (spec §3.1). @public */
export const gcpSpendProjectReadPermission = createPermission({
  name: 'gcp.spend.project.read',
  attributes: { action: 'read' },
});

/** Edit threshold, pacing and cap mode where gcp-core grants `configure` or higher, within policy. @public */
export const gcpSpendProjectConfigurePermission = createPermission({
  name: 'gcp.spend.project.configure',
  attributes: { action: 'update' },
});

/** Approve exceptions, triage alerts, manage defaults, trigger scans, see all projects, export CSV. @public */
export const gcpSpendAdminManagePermission = createPermission({
  name: 'gcp.spend.admin.manage',
  attributes: { action: 'update' },
});

/** Switch live enforcement (vs shadow) and manage hard-cap safety policies. @public */
export const gcpSpendSuperAdminEnforcementPermission = createPermission({
  name: 'gcp.spend.superadmin.enforcement',
  attributes: { action: 'update' },
});

/** Every permission of the plugin, registered with `permissionsRegistry`. @public */
export const gcpSpendPermissions = [
  gcpSpendProjectReadPermission,
  gcpSpendProjectConfigurePermission,
  gcpSpendAdminManagePermission,
  gcpSpendSuperAdminEnforcementPermission,
];
