const mockAssertPlanLimit = jest.fn(async (..._args: unknown[]) => undefined);
const mockCheckPlanLimit = jest.fn(async (..._args: unknown[]) => null as unknown);
jest.mock('@/lib/billing/limits', () => ({
  ...jest.requireActual('@/lib/billing/limits'),
  assertPlanLimit: (...a: unknown[]) => mockAssertPlanLimit(...a),
  checkPlanLimit: (...a: unknown[]) => mockCheckPlanLimit(...a),
}));
const mockAcceptAuditorInvitation = jest.fn(async (..._args: unknown[]) => 'added' as string);
jest.mock('@/lib/auditor/invite', () => ({
  acceptAuditorInvitation: (...a: unknown[]) => mockAcceptAuditorInvitation(...a),
}));
jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  default: {
    organisation: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    project: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
    },
    projectUser: {
      create: jest.fn(),
      upsert: jest.fn(),
    },
    role: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
    organisationUser: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    organisationInvitedUser: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    databaseConfigUser: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    databaseConfig: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    aPIKeys: {
      updateMany: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
  },
}));
jest.mock('@/lib/session', () => ({
  getCurrentUser: jest.fn(),
}));
jest.mock('@/constants/messages', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    UNAUTHORIZED_USER: 'Unauthorized',
    NOT_ORGANISATION_MEMBER: 'Not a member',
    ORGANISATION_NOT_FOUND: 'Org not found',
    ORGANISATION_ONLY_CREATOR_CAN_DELETE: 'Only creator can delete',
    ORGANISATION_CANNOT_DELETE_WITH_MEMBERS: 'Cannot delete with members',
    ONLY_ADMIN_CAN_UPDATE_ORGANISATION: 'Only admin can update',
    ORGANISATION_NOTHING_TO_UPDATE: 'Nothing to update',
    PROJECT_NAME_LENGTH_RANGE_ERROR: 'Project name must be between 1 and 120 characters',
    PROJECT_NOT_FOUND: 'Project not found',
    EMAIL_REQUIRED: 'Email cannot be empty',
    INVALID_EMAIL_FORMAT: 'Invalid email format',
    ONLY_ADMIN_CAN_INVITE: 'Only admin can invite',
    USER_ALREADY_ORGANISATION_MEMBER: 'Already a member',
    USER_ALREADY_INVITED: 'Already invited',
    INVITATION_NOT_FOUND: 'Invitation not found',
    INVITATION_NOT_FOR_YOU: 'Invitation not for you',
    ONLY_ADMIN_CAN_REMOVE_MEMBERS: 'Only admin can remove',
    CANNOT_LEAVE_WITH_MEMBERS: 'Cannot leave with members',
    CREATOR_CANNOT_LEAVE_ALONE: 'Creator cannot leave',
    CANNOT_REMOVE_ADMIN_OR_OWNER: 'Cannot remove admin/owner',
    ONLY_ADMIN_OR_OWNER_CAN_UPDATE_ROLES: 'Only admin/owner can update',
    INVALID_MEMBER_ROLE: 'Invalid role',
    CANNOT_CHANGE_OWNER_ROLE: 'Cannot change owner role',
    CANNOT_CHANGE_ADMIN_ROLE: 'Cannot change admin role',
    ONLY_ADMIN_CAN_CANCEL_INVITATION: 'Only admin can cancel',
  })),
}));
jest.mock('@/utils/error', () => ({
  throwIfError: jest.fn((condition: boolean, msg: string) => {
    if (condition) throw new Error(msg);
  }),
}));
// SHIELD: deleting an organisation goes through closure and the deletion job.
const mockCloseOrganisation = jest.fn().mockResolvedValue({ changed: true, lifecycle: null });
const mockDeleteOrganisationData = jest.fn().mockResolvedValue({ status: 'deleted', counts: {} });
jest.mock('@/lib/offboarding/lifecycle', () => ({
  closeOrganisation: async (...a: unknown[]) => (await mockCloseOrganisation(...a)) ?? { changed: true, lifecycle: null },
}));
jest.mock('@/lib/offboarding/deletion', () => ({
  deleteOrganisationData: async (...a: unknown[]) =>
    (await mockDeleteOrganisationData(...a)) ?? { status: 'deleted', counts: {} },
}));
jest.mock('@/features/organisation-access', () => ({
  canManageOrganisation: jest.fn(),
}));
// SHIELD: removal audits how many API keys it revoked.
jest.mock('@/lib/audit/record', () => ({
  writeAuditEvent: jest.fn(),
}));

import {
  createOrganisation,
  getOrganisationsByUser,
  getCurrentOrganisation,
  setCurrentOrganisation,
  updateOrganisation,
  deleteOrganisation,
  inviteUserToOrganisation,
  getPendingInvitationsForUser,
  acceptInvitation,
  declineInvitation,
  moveInvitationsToMembership,
  removeUserFromOrganisation,
  getOrganisationMembers,
  updateMemberRole,
  getOrganisationPendingInvites,
  cancelInvitation,
  getOrganisationById,
  getDefaultProjectForOrganisation,
  getCurrentProjectForOrganisation,
  setCurrentProject,
  createOrganisationProject,
} from '@/lib/organisation';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/session';
import { throwIfError } from '@/utils/error';
import getMessage from '@/constants/messages';
import { canManageOrganisation } from '@/features/organisation-access';
import { writeAuditEvent } from '@/lib/audit/record';

const mockUser = { id: 'u1', email: 'user@example.com' };
const mockProject = {
  id: 'project1',
  organisationId: 'org1',
  name: 'Default Project',
  slug: 'default',
  isDefault: true,
};
const mockOrg = {
  id: 'org1',
  name: 'Test Org',
  slug: 'test-org-abc123',
  createdByUserId: 'u1',
  _count: { members: 1 },
  projects: [mockProject],
};

beforeEach(() => {
  // Use resetAllMocks to guarantee clean state (clears all mocks including default implementations)
  jest.resetAllMocks();
  // Re-apply throwIfError implementation after reset
  (throwIfError as jest.Mock).mockImplementation((condition: boolean, msg: string) => {
    if (condition) throw new Error(msg);
  });
  // Re-apply getMessage mock after reset
  (getMessage as jest.Mock).mockReturnValue({
    UNAUTHORIZED_USER: 'Unauthorized',
    NOT_ORGANISATION_MEMBER: 'Not a member',
    ORGANISATION_NOT_FOUND: 'Org not found',
    ORGANISATION_ONLY_CREATOR_CAN_DELETE: 'Only creator can delete',
    ORGANISATION_CANNOT_DELETE_WITH_MEMBERS: 'Cannot delete with members',
    ONLY_ADMIN_CAN_UPDATE_ORGANISATION: 'Only admin can update',
    ORGANISATION_NOTHING_TO_UPDATE: 'Nothing to update',
    PROJECT_NAME_LENGTH_RANGE_ERROR: 'Project name must be between 1 and 120 characters',
    PROJECT_NOT_FOUND: 'Project not found',
    EMAIL_REQUIRED: 'Email cannot be empty',
    INVALID_EMAIL_FORMAT: 'Invalid email format',
    ONLY_ADMIN_CAN_INVITE: 'Only admin can invite',
    USER_ALREADY_ORGANISATION_MEMBER: 'Already a member',
    USER_ALREADY_INVITED: 'Already invited',
    INVITATION_NOT_FOUND: 'Invitation not found',
    INVITATION_NOT_FOR_YOU: 'Invitation not for you',
    ONLY_ADMIN_CAN_REMOVE_MEMBERS: 'Only admin can remove',
    CANNOT_LEAVE_WITH_MEMBERS: 'Cannot leave with members',
    CREATOR_CANNOT_LEAVE_ALONE: 'Creator cannot leave',
    CANNOT_REMOVE_ADMIN_OR_OWNER: 'Cannot remove admin/owner',
    ONLY_ADMIN_OR_OWNER_CAN_UPDATE_ROLES: 'Only admin/owner can update',
    INVALID_MEMBER_ROLE: 'Invalid role',
    CANNOT_CHANGE_OWNER_ROLE: 'Cannot change owner role',
    CANNOT_CHANGE_ADMIN_ROLE: 'Cannot change admin role',
    ONLY_ADMIN_CAN_CANCEL_INVITATION: 'Only admin can cancel',
    USER_CANNOT_BE_INVITED: 'Cannot invite',
    DEMO_READ_ONLY_REFUSED: 'Demo is read-only',
  });
  (getCurrentUser as jest.Mock).mockResolvedValue(mockUser);
  // Default: no existing slug (unique slug generation)
  // New members start on the organisation's default role.
  (prisma.role.findFirst as jest.Mock).mockResolvedValue({ id: 'sys-member' });
  (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.project.findFirst as jest.Mock).mockResolvedValue(mockProject);
  (prisma.project.findUnique as jest.Mock).mockResolvedValue(mockProject);
  (prisma.project.create as jest.Mock).mockResolvedValue(mockProject);
  (prisma.projectUser.upsert as jest.Mock).mockResolvedValue({});
  (prisma.project.findMany as jest.Mock).mockResolvedValue([mockProject]);
  (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ current_project_id: 'project1' }]);
  (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);
  // Default: findUnique on organisationUser returns null (not a member by default)
  (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
  // Default: findMany returns empty arrays
  (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.databaseConfigUser.findMany as jest.Mock).mockResolvedValue([]);
  // Default: databaseConfig.findMany returns [] (no org configs)
  (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([]);
  // Default: $transaction executes callback transactions and resolves batch transactions
  (prisma.$transaction as jest.Mock).mockImplementation(async (arg) =>
    typeof arg === 'function' ? arg(prisma) : arg
  );
  // Default: user.findUnique returns null
  (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
  // Default: invited user operations return null/[]
  (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([]);
  // Default: no enterprise extension override (undefined -> fall back to role-based check)
  (canManageOrganisation as jest.Mock).mockResolvedValue(undefined);
});

describe('createOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(createOrganisation('My Org')).rejects.toThrow('Unauthorized');
  });

  it('creates organization and adds creator as owner', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});

    const result = await createOrganisation('My Org');
    expect(result).toEqual(mockOrg);
    expect(prisma.organisation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'My Org', createdByUserId: 'u1' }),
      })
    );
    expect(prisma.organisationUser.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ role: 'owner' }),
      })
    );
  });

  // Which organisation somebody lands in after creating one. A customer who
  // signed up and made theirs was left parked in the platform's own
  // organisation, because a new one was never made current.
  it('switches the creator to the new organization when they own none', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce({ role: 'member' });
    (prisma.organisationUser.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    await createOrganisation('ThinkFleet AI');
    expect(prisma.organisationUser.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isCurrent: false } })
    );
    expect(prisma.organisationUser.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: 'owner', isCurrent: true }) })
    );
  });

  it('leaves an owner where they are when they make a second organization', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce({ role: 'owner' });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    await createOrganisation('Second Org');
    expect(prisma.organisationUser.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isCurrent: false }) })
    );
  });

  it('throws when slug generation exhausts retries', async () => {
    // Every slug already exists
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({ id: 'existing' });
    await expect(createOrganisation('My Org')).rejects.toThrow(
      'Unable to generate a unique organization slug'
    );
  });

  it('migrates orphaned DB configs to new org on creation', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});

    // migrateUserConfigsToOrganisation: orphaned configs exist
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([{ databaseConfigId: 'cfg1' }])  // userConfigLinks
      .mockResolvedValueOnce([{ userId: 'u3' }]);              // sharedUserLinks
    (prisma.databaseConfig.updateMany as jest.Mock).mockResolvedValue({});

    // For the shared user u3:
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce(null); // no existing membership
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce(null);  // no current org
    // shareOrganisationDatabaseConfigs for u3: no configs in the org yet
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.update as jest.Mock).mockResolvedValue({});

    const result = await createOrganisation('My Org');
    expect(result).toBeDefined();
    expect(prisma.databaseConfig.updateMany).toHaveBeenCalled();
    expect(prisma.organisationUser.create).toHaveBeenCalledTimes(2); // owner + u3 member
  });

  it('updates existing membership when shared user has no current org', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});

    // migrateUserConfigsToOrganisation:
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([{ databaseConfigId: 'cfg1' }])
      .mockResolvedValueOnce([{ userId: 'u4' }]);
    (prisma.databaseConfig.updateMany as jest.Mock).mockResolvedValue({});

    // u4 already a member BUT has no current org
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'ou4' }); // existing membership
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce(null);  // no current org
    (prisma.organisationUser.update as jest.Mock).mockResolvedValue({});
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.update as jest.Mock).mockResolvedValue({});

    const result = await createOrganisation('My Org');
    expect(result).toBeDefined();
    expect(prisma.organisationUser.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isCurrent: true } })
    );
  });
});

describe('getOrganisationsByUser', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationsByUser()).rejects.toThrow('Unauthorized');
  });

  it('returns mapped organizations', async () => {
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([
      {
        organisation: {
          id: 'org1',
          name: 'Test Org',
          slug: 'test-org',
          createdByUserId: 'u1',
          _count: { members: 2 },
        },
        isCurrent: true,
      },
    ]);

    const result = await getOrganisationsByUser();
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('org1');
    expect(result[0].isCurrent).toBe(true);
    expect(result[0].memberCount).toBe(2);
  });

  it('returns empty array when user has no orgs', async () => {
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([]);
    const result = await getOrganisationsByUser();
    expect(result).toEqual([]);
  });
});

describe('getCurrentOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getCurrentOrganisation()).rejects.toThrow('Unauthorized');
  });

  it('returns null when no current org', async () => {
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValue(null);
    const result = await getCurrentOrganisation();
    expect(result).toBeNull();
  });

  it('returns current org details', async () => {
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValue({
      organisation: {
        id: 'org1',
        name: 'Test Org',
        slug: 'test-org',
        createdByUserId: 'u1',
        _count: { members: 3 },
      },
    });

    const result = await getCurrentOrganisation();
    expect(result).not.toBeNull();
    expect(result!.id).toBe('org1');
    expect(result!.memberCount).toBe(3);
    expect(result!.isCurrent).toBe(true);
  });
});

describe('setCurrentOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentOrganisation('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentOrganisation('org1')).rejects.toThrow('Not a member');
  });

  it('sets current organization via transaction', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$transaction as jest.Mock).mockResolvedValue([{}, {}]);

    const result = await setCurrentOrganisation('org1');
    expect(result).toEqual({ success: true });
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});

describe('updateOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(updateOrganisation('org1', { name: 'New Name' })).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not admin/owner', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'member' });
    await expect(updateOrganisation('org1', { name: 'New Name' })).rejects.toThrow(
      'Only admin can update'
    );
  });

  it('throws when user has no membership at all', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(updateOrganisation('org1', { name: 'New Name' })).rejects.toThrow(
      'Only admin can update'
    );
  });

  it('throws when nothing to update', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(updateOrganisation('org1', {})).rejects.toThrow('Nothing to update');
  });

  it('allows admin role to update organization name', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'admin' });
    (prisma.organisation.update as jest.Mock).mockResolvedValue({ id: 'org1', name: 'New Name' });

    const result = await updateOrganisation('org1', { name: 'New Name' });
    expect(result).toEqual({ id: 'org1', name: 'New Name' });
  });

  it('updates organization name', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.organisation.update as jest.Mock).mockResolvedValue({
      id: 'org1',
      name: 'New Name',
    });

    const result = await updateOrganisation('org1', { name: 'New Name' });
    expect(result).toEqual({ id: 'org1', name: 'New Name' });
    expect(prisma.organisation.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: 'New Name' } })
    );
  });
});

describe('deleteOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(deleteOrganisation('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when organization not found', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(deleteOrganisation('org1')).rejects.toThrow('Org not found');
  });

  it('throws when user is not the creator', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      ...mockOrg,
      createdByUserId: 'other-user',
    });
    await expect(deleteOrganisation('org1')).rejects.toThrow('Only creator can delete');
  });

  it('throws when org has multiple members', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      ...mockOrg,
      _count: { members: 3 },
    });
    await expect(deleteOrganisation('org1')).rejects.toThrow(
      'Cannot delete with members'
    );
  });

  it('deletes organization successfully', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: false });
    (prisma.organisation.delete as jest.Mock).mockResolvedValue({});

    const result = await deleteOrganisation('org1');
    expect(result).toEqual({ success: true });
    // Self-hosted: closed and deleted at once, through the deletion job's path
    // (ClickHouse, legal holds, tombstone) rather than a bare row delete.
    expect(mockCloseOrganisation).toHaveBeenCalledWith(
      expect.objectContaining({ organisationId: 'org1', reason: 'owner_closed', immediate: true })
    );
    expect(mockDeleteOrganisationData).toHaveBeenCalledWith('org1');
    expect(prisma.organisation.delete).not.toHaveBeenCalled();
  });

  it('leaves the organization in place when a legal hold stops the deletion', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    mockDeleteOrganisationData.mockResolvedValueOnce({ status: 'held', holds: 1 });

    const result = await deleteOrganisation('org1');
    expect(result).toEqual({ success: true, scheduled: true, deletion: 'held' });
    expect(prisma.organisationUser.update).not.toHaveBeenCalled();
  });

  it('schedules rather than deletes in the cloud edition', async () => {
    const previous = process.env.SHIELD360_EDITION;
    process.env.SHIELD360_EDITION = 'cloud';
    try {
      (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
      (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: false });
      const result = await deleteOrganisation('org1');
      expect(result).toEqual({ success: true, scheduled: true });
      expect(mockCloseOrganisation).toHaveBeenCalledWith(expect.objectContaining({ immediate: false }));
      expect(mockDeleteOrganisationData).not.toHaveBeenCalled();
    } finally {
      process.env.SHIELD360_EDITION = previous;
    }
  });

  it('sets another org as current after deleting current org', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    (prisma.organisation.delete as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValue({ id: 'ou2' });
    (prisma.organisationUser.update as jest.Mock).mockResolvedValue({});

    await deleteOrganisation('org1');
    expect(prisma.organisationUser.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isCurrent: true } })
    );
  });
});

describe('inviteUserToOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(inviteUserToOrganisation('org1', 'a@b.com')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not admin/owner', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'member' });
    await expect(inviteUserToOrganisation('org1', 'a@b.com')).rejects.toThrow(
      'Only admin can invite'
    );
  });

  it('throws when email is empty after trimming', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(inviteUserToOrganisation('org1', '   ')).rejects.toThrow(
      'Email cannot be empty'
    );
  });

  it('throws when email is invalid', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(inviteUserToOrganisation('org1', 'not-an-email')).rejects.toThrow(
      'Invalid email format'
    );
  });

  it('creates invitation for non-existing user', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.organisationInvitedUser.create as jest.Mock).mockResolvedValue({});

    const result = await inviteUserToOrganisation('org1', 'new@example.com');
    expect(result).toEqual({ added: false, invited: true });
  });

  it('adds existing user directly as member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' }) // hasAdminOrOwnerRole
      .mockResolvedValueOnce(null); // existingMembership check
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'u2', email: 'existing@example.com' });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});

    const result = await inviteUserToOrganisation('org1', 'Existing@Example.com');
    expect(result).toEqual({ added: true, invited: false });
  });

  it('refuses a new member when the hosted plan has no seat left, before writing', async () => {
    const { PlanLimitError } = jest.requireActual('@/lib/billing/limits');
    mockAssertPlanLimit.mockRejectedValueOnce(new PlanLimitError({ resource: 'seats', allowed: 1, used: 1 }, 'No seat'));
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' })
      .mockResolvedValueOnce(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'u2', email: 'x@example.com' });
    await expect(inviteUserToOrganisation('org1', 'x@example.com')).rejects.toThrow('No seat');
    expect(mockAssertPlanLimit).toHaveBeenCalledWith('org1', 'seats');
    expect(prisma.organisationUser.create).not.toHaveBeenCalled();
  });

  it('throws when user already a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' }) // hasAdminOrOwnerRole
      .mockResolvedValueOnce({ id: 'ou1' }); // existingMembership
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'u2' });
    await expect(inviteUserToOrganisation('org1', 'member@example.com')).rejects.toThrow(
      'Already a member'
    );
  });

  it('throws when user already invited', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({ id: 'inv1' });
    await expect(inviteUserToOrganisation('org1', 'invited@example.com')).rejects.toThrow(
      'Already invited'
    );
  });
});

describe('getPendingInvitationsForUser', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getPendingInvitationsForUser()).rejects.toThrow('Unauthorized');
  });

  it('returns pending invitations', async () => {
    (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'inv1',
        organisationId: 'org1',
        invitedByUserId: 'u2',
        createdAt: new Date(),
        organisation: { name: 'Test Org' },
      },
    ]);

    const result = await getPendingInvitationsForUser();
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('inv1');
    expect(result[0].organisationName).toBe('Test Org');
  });
});

describe('acceptInvitation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(acceptInvitation('inv1')).rejects.toThrow('Unauthorized');
  });

  it('throws when invitation not found', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(acceptInvitation('inv1')).rejects.toThrow('Invitation not found');
  });

  it('throws when invitation is not for current user', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      email: 'other@example.com',
      organisationId: 'org1',
    });
    await expect(acceptInvitation('inv1')).rejects.toThrow('Invitation not for you');
  });

  it('accepts invitation and creates membership', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    const result = await acceptInvitation('inv1');
    expect(result).toEqual({ success: true });
    expect(prisma.organisationUser.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ role: 'member', userId: 'u1' }),
      })
    );
    expect(prisma.organisationInvitedUser.delete).toHaveBeenCalled();
  });

  // SHIELD: auditor access — an existing member accepting an Auditor
  // invitation is refused cleanly: the stale invitation goes, nothing else changes.
  it('refuses an Auditor invitation for an existing member and deletes it', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      email: 'user@example.com',
      organisationId: 'org1',
      role: 'auditor',
    });
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});
    mockAcceptAuditorInvitation.mockResolvedValueOnce('already_member');

    await expect(acceptInvitation('inv1')).rejects.toThrow('Already a member');
    expect(prisma.organisationInvitedUser.delete).toHaveBeenCalledWith({ where: { id: 'inv1' } });
    expect(prisma.organisationUser.create).not.toHaveBeenCalled();
    expect(prisma.organisationUser.update).not.toHaveBeenCalled();
  });

  it('shares existing org database configs with new member on acceptance', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv2',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    // shareOrganisationDatabaseConfigs: returns configs to share
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([
      { id: 'cfg1' },
    ]);
    // existingCurrentConfig → null (user has no current config in this org)
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue(null);
    // existingAccess → null (user doesn't have access yet)
    (prisma.databaseConfigUser.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await acceptInvitation('inv2');
    expect(result).toEqual({ success: true });
    expect(prisma.databaseConfigUser.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ databaseConfigId: 'cfg1', userId: 'u1', isCurrent: true }),
      })
    );
  });

  it('does not assign isCurrent when user already has a current db config in org', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv3',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([{ id: 'cfg2' }]);
    // existingCurrentConfig → already has a current one
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({ id: 'existing-dcu' });
    (prisma.databaseConfigUser.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await acceptInvitation('inv3');
    expect(result).toEqual({ success: true });
    expect(prisma.databaseConfigUser.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ isCurrent: false }),
      })
    );
  });
});

describe('declineInvitation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(declineInvitation('inv1')).rejects.toThrow('Unauthorized');
  });

  it('throws when invitation not found', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(declineInvitation('inv1')).rejects.toThrow('Invitation not found');
  });

  it('declines invitation and deletes it', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    const result = await declineInvitation('inv1');
    expect(result).toEqual({ success: true });
    expect(prisma.organisationInvitedUser.delete).toHaveBeenCalledWith({
      where: { id: 'inv1' },
    });
  });
});

describe('moveInvitationsToMembership', () => {
  it('handles no invitations gracefully', async () => {
    (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([]);
    await expect(moveInvitationsToMembership('user@example.com', 'u1')).resolves.toBeUndefined();
  });

  it('creates memberships and deletes invitations', async () => {
    (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([
      { id: 'inv1', organisationId: 'org1' },
    ]);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    await moveInvitationsToMembership('user@example.com', 'u1');
    expect(prisma.organisationUser.create).toHaveBeenCalledTimes(1);
    expect(prisma.organisationInvitedUser.delete).toHaveBeenCalledTimes(1);
  });
});

describe('removeUserFromOrganisation', () => {
  beforeEach(() => {
    // Interactive transactions run against the same mocked client.
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(prisma));
    (prisma.aPIKeys.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
  });

  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow('Unauthorized');
  });

  it('throws when organization not found', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow('Org not found');
  });

  it('throws when creator tries to leave with other members', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });
    (prisma.organisationUser.count as jest.Mock).mockResolvedValue(3);
    await expect(removeUserFromOrganisation('org1', 'u1')).rejects.toThrow(
      'Cannot leave with members'
    );
  });

  it('throws when creator tries to leave as sole member', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });
    (prisma.organisationUser.count as jest.Mock).mockResolvedValue(1);
    await expect(removeUserFromOrganisation('org1', 'u1')).rejects.toThrow(
      'Creator cannot leave'
    );
  });

  it('removes other user when current user is admin', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'owner-id',
    });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' }) // current user's role via findUnique
      .mockResolvedValueOnce({ isCurrent: false }); // membership of target user
    // getUserRoleInOrganisation calls findUnique for current user and target user
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }) // targetUserRole
      .mockResolvedValueOnce({ isCurrent: false }); // membership check at end
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.delete as jest.Mock).mockResolvedValue({});

    const result = await removeUserFromOrganisation('org1', 'u2');
    expect(result).toEqual({ success: true });
  });

  it('removes self (non-creator member)', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u2', email: 'member@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1', // different from u2
    });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: false });
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.delete as jest.Mock).mockResolvedValue({});

    const result = await removeUserFromOrganisation('org1', 'u2');
    expect(result).toEqual({ success: true });
  });

  it('throws when admin tries to remove another admin', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'owner-id',
    });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' })  // currentUserRole (getUserRoleInOrganisation)
      .mockResolvedValueOnce({ role: 'admin' }); // targetUserRole (getUserRoleInOrganisation)

    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow(
      'Cannot remove admin/owner'
    );
  });

  it('throws when trying to remove the organization creator', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'creator-id',
    });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' })   // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }); // targetUserRole

    await expect(removeUserFromOrganisation('org1', 'creator-id')).rejects.toThrow(
      'Cannot remove admin/owner'
    );
  });

  it('sets another org as current when removing user from their current org', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u2', email: 'member@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.delete as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValue({ id: 'ou3' });
    (prisma.organisationUser.update as jest.Mock).mockResolvedValue({});

    const result = await removeUserFromOrganisation('org1', 'u2');
    expect(result).toEqual({ success: true });
    expect(prisma.organisationUser.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { isCurrent: true } })
    );
  });

  it('handles no remaining orgs after removing user from current org', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u2', email: 'member@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.delete as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValue(null); // no remaining orgs

    const result = await removeUserFromOrganisation('org1', 'u2');
    expect(result).toEqual({ success: true });
    // update should NOT have been called (no remaining org to set as current)
    expect(prisma.organisationUser.update).not.toHaveBeenCalled();
  });
});

describe('removeUserFromOrganisation revokes the removed member\'s API keys', () => {
  const callOrder: string[] = [];

  beforeEach(() => {
    callOrder.length = 0;
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => {
      callOrder.push('tx:start');
      const out = await fn(prisma);
      callOrder.push('tx:end');
      return out;
    });
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockImplementation(async () => {
      callOrder.push('links');
      return { count: 1 };
    });
    (prisma.aPIKeys.updateMany as jest.Mock).mockImplementation(async () => {
      callOrder.push('keys');
      return { count: 2 };
    });
    (prisma.organisationUser.delete as jest.Mock).mockImplementation(async () => {
      callOrder.push('membership');
      return {};
    });
    (writeAuditEvent as jest.Mock).mockImplementation(async () => {
      callOrder.push('audit');
    });
  });

  function expectRevokedFor(userId: string, revokedBy: string) {
    expect(prisma.aPIKeys.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.aPIKeys.updateMany).toHaveBeenCalledWith({
      // Only this user's live keys, only for this organisation's configs:
      // other members' keys and the user's keys elsewhere are untouched.
      where: {
        createdByUserId: userId,
        isDeleted: false,
        databaseConfig: { project: { organisationId: 'org1' } },
      },
      data: {
        isDeleted: true,
        deletedAt: expect.any(Date),
        deletedByUserId: revokedBy,
      },
    });
    // Revocation happens with the membership removal, inside one transaction.
    expect(callOrder).toEqual(['tx:start', 'links', 'keys', 'membership', 'tx:end', 'audit']);
  }

  it('revokes keys when an admin removes a member, and audits the count only', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'admin-1', email: 'admin@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({ id: 'org1', createdByUserId: 'owner-id' });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' })
      .mockResolvedValueOnce({ role: 'member' })
      .mockResolvedValueOnce({ isCurrent: false });

    await expect(removeUserFromOrganisation('org1', 'u2')).resolves.toEqual({ success: true });

    expectRevokedFor('u2', 'admin-1');
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'organisation.member.api_keys.revoke',
        targetType: 'user',
        targetId: 'u2',
        metadata: { revokedApiKeys: 2, selfRemoval: false },
      }),
      expect.objectContaining({ actorType: 'user', actorId: 'admin-1', organisationId: 'org1' })
    );
    const audited = JSON.stringify((writeAuditEvent as jest.Mock).mock.calls);
    expect(audited).not.toMatch(/shield360-|"apiKey"|apiKeyHash/);
  });

  it('revokes keys when a member leaves voluntarily', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u2', email: 'member@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({ id: 'org1', createdByUserId: 'u1' });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: false });

    await expect(removeUserFromOrganisation('org1', 'u2')).resolves.toEqual({ success: true });

    expectRevokedFor('u2', 'u2');
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { revokedApiKeys: 2, selfRemoval: true } }),
      expect.anything()
    );
  });

  it('keeps the membership when revocation fails (transaction aborts)', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u2', email: 'member@example.com' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({ id: 'org1', createdByUserId: 'u1' });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: false });
    (prisma.aPIKeys.updateMany as jest.Mock).mockRejectedValue(new Error('db down'));

    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow('db down');
    expect(prisma.organisationUser.delete).not.toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();
  });

  it('revokes nothing when removal is refused', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'admin-1' });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({ id: 'org1', createdByUserId: 'owner-id' });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' })
      .mockResolvedValueOnce({ role: 'admin' });

    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow('Cannot remove admin/owner');
    expect(prisma.aPIKeys.updateMany).not.toHaveBeenCalled();
  });
});

describe('getOrganisationMembers', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationMembers('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationMembers('org1')).rejects.toThrow('Not a member');
  });

  it('returns mapped members', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([
      {
        user: { id: 'u1', email: 'user@example.com', name: 'User', image: null },
        role: 'owner',
        createdAt: new Date(),
      },
    ]);
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });

    const result = await getOrganisationMembers('org1');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('u1');
    expect(result[0].isCreator).toBe(true);
  });
});

describe('updateMemberRole', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(updateMemberRole('org1', 'u2', 'admin')).rejects.toThrow('Unauthorized');
  });

  it('throws when organization not found', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(updateMemberRole('org1', 'u2', 'admin')).rejects.toThrow('Org not found');
  });

  it('throws when invalid role provided', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    await expect(updateMemberRole('org1', 'u2', 'superadmin')).rejects.toThrow('Invalid role');
  });

  // SHIELD: auditor access — no path turns a member into an Auditor in place
  // (which would leave their API keys live); an Auditor is only ever invited.
  it('refuses to turn a member into an Auditor', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    await expect(updateMemberRole('org1', 'u2', 'auditor')).rejects.toThrow('Invalid role');
    expect(prisma.organisationUser.update).not.toHaveBeenCalled();
  });

  it('throws when trying to change owner role', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      ...mockOrg,
      createdByUserId: 'u2',
    });
    await expect(updateMemberRole('org1', 'u2', 'member')).rejects.toThrow(
      'Cannot change owner role'
    );
  });

  it('updates member role successfully', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }); // targetUserRole
    (prisma.organisationUser.update as jest.Mock).mockResolvedValue({});

    const result = await updateMemberRole('org1', 'u2', 'admin');
    expect(result).toEqual({ success: true });
  });

  it('throws when admin tries to change role of another admin', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' })  // currentUserRole (admin, not owner)
      .mockResolvedValueOnce({ role: 'admin' }); // targetUserRole (also admin)

    await expect(updateMemberRole('org1', 'u2', 'member')).rejects.toThrow(
      'Cannot change admin role'
    );
  });
});

describe('getOrganisationPendingInvites', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationPendingInvites('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationPendingInvites('org1')).rejects.toThrow('Not a member');
  });

  it('returns pending invites', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([
      { id: 'inv1', email: 'invited@example.com', createdAt: new Date() },
    ]);

    const result = await getOrganisationPendingInvites('org1');
    expect(result).toHaveLength(1);
    expect(result[0].email).toBe('invited@example.com');
  });
});

describe('cancelInvitation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(cancelInvitation('inv1')).rejects.toThrow('Unauthorized');
  });

  it('throws when invitation not found', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(cancelInvitation('inv1')).rejects.toThrow('Invitation not found');
  });

  it('throws when user is not admin/owner', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      organisationId: 'org1',
      organisation: { id: 'org1' },
    });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'member' });
    await expect(cancelInvitation('inv1')).rejects.toThrow('Only admin can cancel');
  });

  it('cancels invitation successfully', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      organisationId: 'org1',
      organisation: { id: 'org1' },
    });
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});

    const result = await cancelInvitation('inv1');
    expect(result).toEqual({ success: true });
  });
});

describe('getOrganisationById', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationById('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(getOrganisationById('org1')).rejects.toThrow('Not a member');
  });

  it('returns null when organization not found', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(null);

    const result = await getOrganisationById('org1');
    expect(result).toBeNull();
  });

  it('returns organization details', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ isCurrent: true });
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      name: 'Test Org',
      slug: 'test-org',
      createdByUserId: 'u1',
      _count: { members: 2 },
    });

    const result = await getOrganisationById('org1');
    expect(result).not.toBeNull();
    expect(result!.id).toBe('org1');
    expect(result!.memberCount).toBe(2);
  });
});

describe('getDefaultProjectForOrganisation', () => {
  it('returns existing default project when found', async () => {
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(mockProject);
    const result = await getDefaultProjectForOrganisation('org1');
    expect(result).toEqual(mockProject);
    expect(prisma.project.create).not.toHaveBeenCalled();
  });

  it('creates a default project when none exists', async () => {
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.project.create as jest.Mock).mockResolvedValue(mockProject);

    const result = await getDefaultProjectForOrganisation('org1');
    expect(result).toEqual(mockProject);
    expect(prisma.project.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organisationId: 'org1',
          name: 'Default Project',
          slug: 'default',
          isDefault: true,
        }),
      })
    );
  });
});

describe('getCurrentProjectForOrganisation', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getCurrentProjectForOrganisation('org1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(getCurrentProjectForOrganisation('org1')).rejects.toThrow('Not a member');
  });

  it('returns the current project when set and valid', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ current_project_id: 'project1' }]);
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(mockProject);

    const result = await getCurrentProjectForOrganisation('org1');
    expect(result).toEqual(mockProject);
  });

  it('falls back to default project when current project id points to a missing/foreign project', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ current_project_id: 'stale-project' }]);
    // First findFirst call (lookup by id+org) misses, second (getDefaultProjectForOrganisation) hits
    (prisma.project.findFirst as jest.Mock)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mockProject);
    (prisma.$executeRaw as jest.Mock).mockResolvedValue(1);

    const result = await getCurrentProjectForOrganisation('org1');
    expect(result).toEqual(mockProject);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('falls back to default project when no current project id is set', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ current_project_id: null }]);
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(mockProject);

    const result = await getCurrentProjectForOrganisation('org1');
    expect(result).toEqual(mockProject);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });
});

describe('setCurrentProject', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentProject('org1', 'project1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user is not a member', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentProject('org1', 'project1')).rejects.toThrow('Not a member');
  });

  it('throws when project does not exist', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentProject('org1', 'missing')).rejects.toThrow('Project not found');
  });

  it('throws when project belongs to a different organization', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue({
      id: 'project1',
      organisationId: 'other-org',
    });
    await expect(setCurrentProject('org1', 'project1')).rejects.toThrow('Project not found');
  });

  it('sets the current project successfully', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue(mockProject);

    const result = await setCurrentProject('org1', 'project1');
    expect(result).toEqual({ success: true });
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });
});

describe('createOrganisationProject', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(createOrganisationProject('org1', 'My Project')).rejects.toThrow('Unauthorized');
  });

  it('throws when name is empty after trimming', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(createOrganisationProject('org1', '   ')).rejects.toThrow(
      'Project name must be between 1 and 120 characters'
    );
  });

  it('throws when name exceeds 120 characters', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(
      createOrganisationProject('org1', 'a'.repeat(121))
    ).rejects.toThrow('Project name must be between 1 and 120 characters');
  });

  it('throws when user is not admin/owner', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'member' });
    await expect(createOrganisationProject('org1', 'My Project')).rejects.toThrow(
      'Only admin can update'
    );
  });

  it('refuses a project past the hosted plan limit, before creating it', async () => {
    const { PlanLimitError } = jest.requireActual('@/lib/billing/limits');
    mockAssertPlanLimit.mockRejectedValueOnce(new PlanLimitError({ resource: 'projects', allowed: 1, used: 1 }, 'No project'));
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    await expect(createOrganisationProject('org1', 'Second')).rejects.toThrow('No project');
    expect(mockAssertPlanLimit).toHaveBeenCalledWith('org1', 'projects');
    expect(prisma.project.create).not.toHaveBeenCalled();
  });

  it('creates a project and assigns all org members to it', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue(null); // slug is unique
    (prisma.project.create as jest.Mock).mockResolvedValue({
      id: 'project2',
      organisationId: 'org1',
      name: 'My Project',
      slug: 'my-project-abc123',
    });
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([
      { id: 'ou1', userId: 'u1' },
    ]);
    (prisma.projectUser.create as jest.Mock).mockResolvedValue({});

    const result = await createOrganisationProject('org1', 'My Project');
    expect(result).toEqual(
      expect.objectContaining({ id: 'project2', name: 'My Project' })
    );
    expect(prisma.projectUser.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ projectId: 'project2', userId: 'u1' }),
      })
    );
  });

  it('falls back to "project" base slug when name has no alphanumeric characters', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.project.create as jest.Mock).mockResolvedValue({
      id: 'project3',
      organisationId: 'org1',
      name: '!!!',
      slug: 'project-abc123',
    });
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([]);

    await createOrganisationProject('org1', '!!!');
    expect(prisma.project.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          slug: expect.stringMatching(/^project-/),
        }),
      })
    );
  });

  it('throws when slug generation exhausts retries', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ role: 'owner' });
    (prisma.project.findUnique as jest.Mock).mockResolvedValue({ id: 'existing' }); // always collides
    await expect(createOrganisationProject('org1', 'My Project')).rejects.toThrow(
      'Unable to generate a unique project slug'
    );
  });
});

describe('removeUserFromOrganisation with enterprise extension hook', () => {
  beforeEach(() => {
    (prisma.$transaction as jest.Mock).mockImplementation(async (fn: any) => fn(prisma));
    (prisma.aPIKeys.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
  });

  it('honors a true extension decision even if current user is only a member', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'owner-id',
    });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'member' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }) // targetUserRole
      .mockResolvedValueOnce({ isCurrent: false }); // membership check at end
    (canManageOrganisation as jest.Mock).mockResolvedValue(true);
    (prisma.databaseConfigUser.deleteMany as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.delete as jest.Mock).mockResolvedValue({});

    const result = await removeUserFromOrganisation('org1', 'u2');
    expect(result).toEqual({ success: true });
  });

  it('honors a false extension decision even if current user is admin', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'owner-id',
    });
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'admin' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }); // targetUserRole
    (canManageOrganisation as jest.Mock).mockResolvedValue(false);

    await expect(removeUserFromOrganisation('org1', 'u2')).rejects.toThrow(
      'Only admin can remove'
    );
  });
});

describe('updateMemberRole with enterprise extension hook', () => {
  it('honors a true extension decision even if current user is only a member', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'member' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }); // targetUserRole
    (canManageOrganisation as jest.Mock).mockResolvedValue(true);
    (prisma.organisationUser.update as jest.Mock).mockResolvedValue({});

    const result = await updateMemberRole('org1', 'u2', 'admin');
    expect(result).toEqual({ success: true });
  });

  it('honors a false extension decision even if current user is owner', async () => {
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' }) // currentUserRole
      .mockResolvedValueOnce({ role: 'member' }); // targetUserRole
    (canManageOrganisation as jest.Mock).mockResolvedValue(false);

    await expect(updateMemberRole('org1', 'u2', 'admin')).rejects.toThrow(
      'Only admin/owner can update'
    );
  });
});

describe('hasAdminOrOwnerRole extension hook (via updateOrganisation)', () => {
  it('honors a true extension decision even when user has no membership', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue(null);
    (canManageOrganisation as jest.Mock).mockResolvedValue(true);
    (prisma.organisation.update as jest.Mock).mockResolvedValue({ id: 'org1', name: 'New Name' });

    const result = await updateOrganisation('org1', { name: 'New Name' });
    expect(result).toEqual({ id: 'org1', name: 'New Name' });
  });
});

describe('setCurrentOrganisation project id fallback', () => {
  it('falls back to the default project id when membership has no current project id', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$queryRaw as jest.Mock).mockResolvedValue([{ current_project_id: null }]);
    (prisma.project.findFirst as jest.Mock).mockResolvedValue(mockProject);
    (prisma.$transaction as jest.Mock).mockResolvedValue([{}, {}]);

    const result = await setCurrentOrganisation('org1');
    expect(result).toEqual({ success: true });
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });
});

describe('getOrganisationMembers role mapping', () => {
  it('reports actual role for non-creator members', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([
      {
        user: { id: 'u2', email: 'member@example.com', name: 'Member', image: null },
        role: 'member',
        createdAt: new Date(),
      },
    ]);
    (prisma.organisation.findUnique as jest.Mock).mockResolvedValue({
      id: 'org1',
      createdByUserId: 'u1',
    });

    const result = await getOrganisationMembers('org1');
    expect(result[0].isCreator).toBe(false);
    expect(result[0].role).toBe('member');
  });
});

describe('assignUserToAllOrganisationProjects (via acceptInvitation)', () => {
  it('adds user to all projects and sets current project when none is set', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv-assign-1',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'ou-membership' });
    (prisma.project.findMany as jest.Mock).mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ current_project_id: null }]);

    const result = await acceptInvitation('inv-assign-1');
    expect(result).toEqual({ success: true });
    expect(prisma.projectUser.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('skips setting current project when organization has no projects yet', async () => {
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv-assign-2',
      email: 'user@example.com',
      organisationId: 'org1',
    });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    (prisma.organisationInvitedUser.delete as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'ou-membership' });
    (prisma.project.findMany as jest.Mock).mockResolvedValue([]);

    const result = await acceptInvitation('inv-assign-2');
    expect(result).toEqual({ success: true });
    expect(prisma.projectUser.upsert).not.toHaveBeenCalled();
  });
});

describe('createOrganisation migration edge cases', () => {
  it('keeps existing membership as-is (no update) when shared user already has a current org', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});

    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([{ databaseConfigId: 'cfg1' }]) // userConfigLinks
      .mockResolvedValueOnce([{ userId: 'u5' }]); // sharedUserLinks
    (prisma.databaseConfig.updateMany as jest.Mock).mockResolvedValue({});

    // The creator already owns their current organisation, so the new one is
    // not made current — the first findFirst is the creator's own lookup.
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce({ role: 'owner' });
    // u5 already a member AND already has a current org
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'ou5' });
    (prisma.organisationUser.findFirst as jest.Mock).mockResolvedValueOnce({ id: 'ou-current' });
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.update as jest.Mock).mockResolvedValue({});
    (prisma.organisationUser.findMany as jest.Mock).mockResolvedValue([]); // assign-to-all-projects: no membership match branch

    const result = await createOrganisation('My Org');
    expect(result).toBeDefined();
    expect(prisma.organisationUser.update).not.toHaveBeenCalled();
  });
});

// SHIELD: demo — the shared demo user belongs to the demo organisation and
// nothing else: its email is public, so no admin may add it anywhere, and it
// can never switch to another organisation (lib/demo/membership.ts).
describe('the shared demo user', () => {
  const saved = { ...process.env };
  const DEMO_ORG = 'demoorg_northwind01';
  const DEMO_USER = 'demouser_northwind01';
  const demoUser = { id: DEMO_USER, email: 'visitor@demo.shield360.invalid' };

  beforeEach(() => {
    process.env.SHIELD360_EDITION = 'cloud';
    process.env.SHIELD360_DEMO_ORGANISATION_ID = DEMO_ORG;
    process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...saved };
    (console.log as jest.Mock).mockRestore?.();
  });

  it('cannot be invited to another organization, and nothing is written', async () => {
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValueOnce({ role: 'owner' });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(demoUser);
    await expect(inviteUserToOrganisation('attacker-org-1', 'Visitor@Demo.Shield360.invalid')).rejects.toThrow('Cannot invite');
    expect(prisma.organisationUser.create).not.toHaveBeenCalled();
    expect(prisma.organisationInvitedUser.create).not.toHaveBeenCalled();
  });

  it('still lets admins invite everybody else', async () => {
    (prisma.organisationUser.findUnique as jest.Mock)
      .mockResolvedValueOnce({ role: 'owner' })
      .mockResolvedValueOnce(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ id: 'u2', email: 'existing@example.com' });
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({});
    expect(await inviteUserToOrganisation('org1', 'existing@example.com')).toEqual({ added: true, invited: false });
  });

  it('cannot accept an invitation', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(demoUser);
    (prisma.organisationInvitedUser.findUnique as jest.Mock).mockResolvedValue({
      id: 'inv1',
      email: demoUser.email,
      organisationId: 'attacker-org-1',
    });
    await expect(acceptInvitation('inv1')).rejects.toThrow('Cannot invite');
    expect(prisma.organisationUser.create).not.toHaveBeenCalled();
  });

  it('never has pending invitations turned into memberships', async () => {
    (prisma.organisationInvitedUser.findMany as jest.Mock).mockResolvedValue([{ id: 'inv1', organisationId: 'attacker-org-1' }]);
    await moveInvitationsToMembership(demoUser.email, DEMO_USER);
    expect(prisma.organisationInvitedUser.findMany).not.toHaveBeenCalled();
    expect(prisma.organisationUser.create).not.toHaveBeenCalled();
  });

  it('is not made a member when somebody who shared a config with it creates an organization', async () => {
    (prisma.organisation.create as jest.Mock).mockResolvedValue(mockOrg);
    (prisma.organisationUser.create as jest.Mock).mockResolvedValue({ id: 'ou-creator' });
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([{ databaseConfigId: 'orphan-cfg-1' }])
      .mockResolvedValueOnce([{ userId: DEMO_USER }]);
    (prisma.databaseConfig.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    await createOrganisation('Attacker Org');
    expect(prisma.organisationUser.create).toHaveBeenCalledTimes(1);
    expect(prisma.organisationUser.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: 'u1' }) }));
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('cannot create an organization of its own', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(demoUser);
    await expect(createOrganisation('Mine')).rejects.toThrow('Demo is read-only');
    expect(prisma.organisation.create).not.toHaveBeenCalled();
  });

  it('cannot switch to any organization but the demo, even with a membership there', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(demoUser);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou-attacker' });
    await expect(setCurrentOrganisation('attacker-org-1')).rejects.toThrow('Not a member');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await expect(setCurrentProject('attacker-org-1', 'project1')).rejects.toThrow('Not a member');
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('can still make the demo organization current', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(demoUser);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou-demo' });
    (prisma.$transaction as jest.Mock).mockResolvedValue([{}, {}]);
    expect(await setCurrentOrganisation(DEMO_ORG)).toEqual({ success: true });
  });

  it('changes nothing for anybody when the demo is off', async () => {
    delete process.env.SHIELD360_DEMO_USER_ID;
    (getCurrentUser as jest.Mock).mockResolvedValue(demoUser);
    (prisma.organisationUser.findUnique as jest.Mock).mockResolvedValue({ id: 'ou1' });
    (prisma.$transaction as jest.Mock).mockResolvedValue([{}, {}]);
    expect(await setCurrentOrganisation('org1')).toEqual({ success: true });
  });
});
