import { isSuitePermissionName } from '@gcp-backstage/backstage-plugin-gcp-core-common';
import {
  gcpSpendAdminManagePermission,
  gcpSpendPermissions,
  gcpSpendProjectConfigurePermission,
  gcpSpendProjectReadPermission,
  gcpSpendSuperAdminEnforcementPermission,
} from './permissions';

describe('gcp.spend permissions (spec §3.1)', () => {
  it('declares the four permissions of the spec', () => {
    expect(gcpSpendPermissions.map(p => p.name)).toEqual([
      'gcp.spend.project.read',
      'gcp.spend.project.configure',
      'gcp.spend.admin.manage',
      'gcp.spend.superadmin.enforcement',
    ]);
  });

  it('follows the suite naming <prefix>.<resource>.<action>', () => {
    for (const p of gcpSpendPermissions)
      expect(isSuitePermissionName(p.name)).toBe(true);
  });

  it('marks reads as read and changes as update', () => {
    expect(gcpSpendProjectReadPermission.attributes.action).toBe('read');
    expect(gcpSpendProjectConfigurePermission.attributes.action).toBe('update');
    expect(gcpSpendAdminManagePermission.attributes.action).toBe('update');
    expect(gcpSpendSuperAdminEnforcementPermission.attributes.action).toBe(
      'update',
    );
  });
});
