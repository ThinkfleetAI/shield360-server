jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  default: {
    databaseConfig: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      upsert: jest.fn(),
      delete: jest.fn(),
    },
    databaseConfigUser: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    databaseConfigInvitedUser: {
      findMany: jest.fn(),
      create: jest.fn(),
    },
    project: {
      findFirst: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
    connectorInstance: {
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    telemetrySourceBinding: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    projectEnvironment: {
      upsert: jest.fn(),
    },
  },
}));
jest.mock('@/lib/session', () => ({
  getCurrentUser: jest.fn(),
}));
jest.mock('@/lib/organisation', () => ({
  getCurrentOrganisation: jest.fn(),
  getCurrentProjectForOrganisation: jest.fn(),
}));
jest.mock('../../lib/organisation', () => ({
  getCurrentOrganisation: jest.fn(),
  getCurrentProjectForOrganisation: jest.fn(),
}));
jest.mock('@/utils/asaw', () => jest.fn());
let requestHeaders: Record<string, string> = {};
jest.mock('next/headers', () => ({
  headers: jest.fn(async () => ({
    get: (name: string) => requestHeaders[name.toLowerCase()] ?? null,
  })),
}));
jest.mock('@/constants/messages', () => ({
  __esModule: true,
  default: jest.fn(() => ({
    UNAUTHORIZED_USER: 'Unauthorized',
    DB_CONFIG_NOT_IN_CURRENT_PROJECT: "Database config doesn't exist in current project",
    CURRENT_DB_CONFIG_SET_SUCCESS: 'Current DB config set successfully!',
    DATABASE_CONFIG_TARGET_IN_USE: 'That ClickHouse database is already used by another project.',
    DATABASE_CONFIG_ENVIRONMENT_TAKEN: (environment: string, existing: string) => `This project already has a database for "${environment}" ("${existing}").`,
    DATABASE_CONFIG_ENVIRONMENT_MISSING: (environment: string) => `No database for "${environment}".`,
    DATABASE_CONFIG_ENVIRONMENT_NO_ACCESS: (environment: string) => `No access to "${environment}".`,
    DATABASE_CONFIG_ENVIRONMENT_INVALID: 'Invalid environment.',
    USER_CANNOT_BE_INVITED: 'This account cannot be invited or given access.',
    BYO_CLICKHOUSE_SAAS_REFUSED: 'Shield360 Cloud keeps your data in Shield360-managed ClickHouse; bring-your-own databases are available on self-hosted.',
  })),
}));
jest.mock('@/utils/error', () => ({
  throwIfError: jest.fn((condition: boolean, msg: string) => {
    if (condition) throw new Error(msg);
  }),
}));
jest.mock('@/clickhouse/migrations', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('@/utils/log', () => ({
  consoleLog: jest.fn(),
}));
// No real DNS in tests: names resolve to a documentation address, except the
// one that stands for a name pointing at the cloud metadata service.
jest.mock('@/lib/platform/clickhouse/endpoint', () => {
  const actual = jest.requireActual('@/lib/platform/clickhouse/endpoint');
  return {
    ...actual,
    prepareClickHouseEndpoint: (input: { host: unknown; port: unknown; secure?: unknown }) =>
      actual.prepareClickHouseEndpoint(input, {
        lookup: async (host: string) => [{ address: host === 'metadata.attacker.example' ? '169.254.169.254' : '203.0.113.10' }],
      }),
  };
});

import {
  getDBConfigByUser,
  getDBConfigById,
  getDBConfigByIdInternal,
  getDBConfigByIdForUser,
  getDBConfigByIdForBackground,
  getFirstDBConfig,
  upsertDBConfig,
  deleteDBConfig,
  setCurrentDBConfig,
  shareDBConfig,
  moveSharedDBConfigToDBUser,
} from '@/lib/db-config';
import prisma from '@/lib/prisma';
import { getCurrentUser } from '@/lib/session';
import { getCurrentOrganisation, getCurrentProjectForOrganisation } from '../../lib/organisation';
import asaw from '@/utils/asaw';
import migrations from '@/clickhouse/migrations';
import { openDatabaseConfigPassword } from '@/lib/tenancy/db-config-password';

const mockUser = { id: 'u1', email: 'user@example.com' };
const mockOrg = { id: 'org1', name: 'Test Org' };
const mockProject = { id: 'project1', organisationId: 'org1', name: 'Default Project' };
const mockDbConfig = {
  id: 'db1',
  name: 'Test DB',
  host: 'clickhouse.example.com',
  port: '8123',
  username: 'admin',
  password: 'pass',
  database: 'default',
  projectId: 'project1',
  createdByUserId: 'u1',
  createdAt: new Date(),
};

beforeEach(() => {
  jest.clearAllMocks();
  requestHeaders = {};
  (getCurrentUser as jest.Mock).mockResolvedValue(mockUser);
  (getCurrentOrganisation as jest.Mock).mockResolvedValue(mockOrg);
  (getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(mockProject);
  (prisma.databaseConfigUser.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.databaseConfigUser.count as jest.Mock).mockResolvedValue(0);
  (prisma.connectorInstance.upsert as jest.Mock).mockResolvedValue({});
  (prisma.connectorInstance.deleteMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.telemetrySourceBinding.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.telemetrySourceBinding.create as jest.Mock).mockResolvedValue({});
  (prisma.projectEnvironment.upsert as jest.Mock).mockResolvedValue({});
});

describe('getDBConfigByUser', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getDBConfigByUser()).rejects.toThrow('Unauthorized');
  });

  it('returns empty array when no db configs', async () => {
    const result = await getDBConfigByUser();
    expect(result).toEqual([]);
  });

  it('returns configs with permissions and isCurrent flag', async () => {
    const mockUserConfig = {
      databaseConfigId: 'db1',
      isCurrent: true,
      databaseConfig: mockDbConfig,
      canEdit: true,
      canDelete: true,
      canShare: false,
    };
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([]) // orphaned configs query
      .mockResolvedValueOnce([mockUserConfig]); // user configs query
    const result = (await getDBConfigByUser()) as any;
    expect(result).toHaveLength(1);
    expect(result[0].isCurrent).toBe(true);
    expect(result[0].permissions.canEdit).toBe(true);
    expect(result[0].permissions.canShare).toBe(false);
  });

  it('returns currentOnly config when currentOnly=true', async () => {
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfig: mockDbConfig,
    });
    const result = await getDBConfigByUser(true);
    expect(result).toEqual(mockDbConfig);
  });

  it('returns the selected environment\'s config when the request names one (currentOnly=true)', async () => {
    requestHeaders = { 'x-shield360-environment': 'staging' };
    const staging = { ...mockDbConfig, id: 'db-staging', environment: 'staging' };
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({ databaseConfig: staging });
    const result = await getDBConfigByUser(true);
    expect(result).toEqual(staging);
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', databaseConfig: { projectId: 'project1', environment: 'staging' } },
      })
    );
  });

  it('marks the selected environment\'s config current in the list, not the stored flag', async () => {
    requestHeaders = { 'x-shield360-environment': 'staging' };
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { databaseConfigId: 'db1', isCurrent: true, databaseConfig: { ...mockDbConfig, environment: 'production' }, canEdit: true, canDelete: true, canShare: true },
        { databaseConfigId: 'db2', isCurrent: false, databaseConfig: { ...mockDbConfig, id: 'db2', environment: 'staging' }, canEdit: true, canDelete: true, canShare: true },
      ]);
    const result = (await getDBConfigByUser()) as any[];
    expect(result.map((config) => [config.id, config.isCurrent])).toEqual([
      ['db1', false],
      ['db2', true],
    ]);
  });

  it('returns undefined when no current config (currentOnly=true)', async () => {
    const result = await getDBConfigByUser(true);
    expect(result).toBeUndefined();
  });

  it('auto-migrates orphaned configs when project exists', async () => {
    (prisma.databaseConfigUser.findMany as jest.Mock)
      .mockResolvedValueOnce([{ databaseConfigId: 'db-orphan' }]) // orphaned
      .mockResolvedValueOnce([]); // user configs
    (prisma.databaseConfig.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    await getDBConfigByUser();
    expect(prisma.databaseConfig.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectId: 'project1' } })
    );
  });

  it('does not auto-migrate when no current org', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    await getDBConfigByUser();
    expect(prisma.databaseConfig.updateMany).not.toHaveBeenCalled();
  });
});

describe('getDBConfigById', () => {
  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(getDBConfigById({ id: 'db1' })).rejects.toThrow('Unauthorized');
  });

  it('returns the db config only when the current user has project-scoped access', async () => {
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfig: mockDbConfig,
    });
    const result = await getDBConfigById({ id: 'db1' });
    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u1',
          databaseConfigId: 'db1',
          databaseConfig: { projectId: 'project1' },
        }),
      })
    );
  });

  it('returns null when the user cannot access the config', async () => {
    const result = await getDBConfigById({ id: 'nonexistent' });
    expect(result).toBeNull();
  });
});

describe('getDBConfigByIdInternal', () => {
  it('returns the db config by id without user scoping for trusted internal callers', async () => {
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue(mockDbConfig);
    const result = await getDBConfigByIdInternal({ id: 'db1' });
    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfig.findUnique).toHaveBeenCalledWith({ where: { id: 'db1' } });
  });
});

describe('getDBConfigByIdForBackground', () => {
  it('uses the internal lookup when there is no user session', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue(mockDbConfig);
    const result = await getDBConfigByIdForBackground({ id: 'db1' });
    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfig.findUnique).toHaveBeenCalledWith({ where: { id: 'db1' } });
    expect(prisma.databaseConfigUser.findFirst).not.toHaveBeenCalled();
  });

  it('keeps user and project scoping when a session exists', async () => {
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfig: mockDbConfig,
    });
    const result = await getDBConfigByIdForBackground({ id: 'db1' });
    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u1',
          databaseConfigId: 'db1',
        }),
      })
    );
  });
});

describe('getDBConfigByIdForUser', () => {
  it('returns null when the current organization has no accessible project', async () => {
    (getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(null);
    const result = await getDBConfigByIdForUser({ id: 'db1', userId: 'u1' });
    expect(result).toBeNull();
    expect(prisma.databaseConfigUser.findFirst).not.toHaveBeenCalled();
  });

  it('scopes to orphaned (null-project) configs when there is no current organization', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfig: mockDbConfig,
    });

    const result = await getDBConfigByIdForUser({ id: 'db1', userId: 'u1' });

    expect(result).toEqual(mockDbConfig);
    expect(getCurrentProjectForOrganisation).not.toHaveBeenCalled();
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ databaseConfig: { projectId: null } }),
      })
    );
  });

  it('filters explicit db config access by user and current project', async () => {
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfig: mockDbConfig,
    });

    const result = await getDBConfigByIdForUser({ id: 'db1', userId: 'u1' });

    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: 'u1',
          databaseConfigId: 'db1',
          databaseConfig: { projectId: 'project1' },
        }),
      })
    );
  });
});

describe('getFirstDBConfig', () => {
  it('returns the earliest-created database config', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue(mockDbConfig);
    const result = await getFirstDBConfig();
    expect(result).toEqual(mockDbConfig);
    expect(prisma.databaseConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: 'asc' } })
    );
  });

  it('returns null when no configs exist', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue(null);
    const result = await getFirstDBConfig();
    expect(result).toBeNull();
  });
});

describe('upsertDBConfig', () => {
  const validConfig = {
    name: 'My DB',
    username: 'admin',
    host: 'clickhouse.example.com',
    port: '8123',
    database: 'default',
  };

  it('throws when name is missing', async () => {
    await expect(
      upsertDBConfig({ username: 'a', host: 'b', port: '1', database: 'd' })
    ).rejects.toThrow('No name provided');
  });

  it('throws when username is missing', async () => {
    await expect(
      upsertDBConfig({ name: 'a', host: 'b', port: '1', database: 'd' })
    ).rejects.toThrow('No username provided');
  });

  it('throws when host is missing', async () => {
    await expect(
      upsertDBConfig({ name: 'a', username: 'b', port: '1', database: 'd' })
    ).rejects.toThrow('No host provided');
  });

  it('throws when port is missing', async () => {
    await expect(
      upsertDBConfig({ name: 'a', username: 'b', host: 'c', database: 'd' })
    ).rejects.toThrow('No port provided');
  });

  it('throws when database is missing', async () => {
    await expect(
      upsertDBConfig({ name: 'a', username: 'b', host: 'c', port: '1' })
    ).rejects.toThrow('No database provided');
  });

  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(upsertDBConfig(validConfig)).rejects.toThrow('Unauthorized');
  });

  // SHIELD: one database, one project; one config per project and environment.
  it('refuses a database another project already uses', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'platform', name: 'Default DB', projectId: 'another-project', environment: 'production', host: validConfig.host, port: '8123', database: validConfig.database },
    ]);
    await expect(upsertDBConfig(validConfig)).rejects.toThrow('already used by another project');
    expect(prisma.databaseConfig.upsert).not.toHaveBeenCalled();
    expect(prisma.databaseConfig.create).not.toHaveBeenCalled();
  });

  it('throws when db name already exists', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'other-db' });
    await expect(upsertDBConfig(validConfig)).rejects.toThrow('DB config Name already exists');
  });

  it('throws when the host fails SSRF validation', async () => {
    await expect(
      upsertDBConfig({ ...validConfig, host: 'ftp://evil.example.com' })
    ).rejects.toThrow('http:// or https://');
    await expect(
      upsertDBConfig({ ...validConfig, host: 'https://user:pw@evil.example.com' })
    ).rejects.toThrow('no path, query or credentials');
    await expect(
      upsertDBConfig({ ...validConfig, host: 'http://169.254.169.254' })
    ).rejects.toThrow(/not allowed/);
    await expect(
      upsertDBConfig({ ...validConfig, host: 'metadata.attacker.example' })
    ).rejects.toThrow(/cloud metadata/);
    expect(prisma.databaseConfig.upsert).not.toHaveBeenCalled();
  });

  // SHIELD: four-pillar billing (OWNER 2026-11-18) — Shield360 Cloud keeps telemetry only in Shield360-managed ClickHouse.
  it('refuses a config on a customer\'s own ClickHouse in the cloud, before anything is written', async () => {
    const saved = { edition: process.env.SHIELD360_EDITION, host: process.env.INIT_DB_HOST, password: process.env.INIT_DB_PASSWORD };
    process.env.SHIELD360_EDITION = 'cloud';
    process.env.INIT_DB_HOST = 'clickhouse';
    process.env.INIT_DB_PASSWORD = 'configured';
    try {
      await expect(upsertDBConfig(validConfig)).rejects.toThrow('Shield360-managed ClickHouse');
      expect(prisma.databaseConfig.upsert).not.toHaveBeenCalled();
      expect(prisma.databaseConfig.create).not.toHaveBeenCalled();
    } finally {
      for (const [key, value] of [['SHIELD360_EDITION', saved.edition], ['INIT_DB_HOST', saved.host], ['INIT_DB_PASSWORD', saved.password]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('stores an https:// host, and https for a TLS port, so ClickHouse Cloud can connect', async () => {
    (asaw as jest.Mock).mockResolvedValue([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    await upsertDBConfig({ ...validConfig, host: 'https://abc.eu-west-1.aws.clickhouse.cloud:8443', port: '' as any });
    let saved = (prisma.databaseConfig.upsert as jest.Mock).mock.calls.at(-1)[0].create;
    expect(saved.host).toBe('https://abc.eu-west-1.aws.clickhouse.cloud');
    expect(saved.port).toBe('8443');

    await upsertDBConfig({ ...validConfig, host: 'abc.eu-west-1.aws.clickhouse.cloud', port: '8443' });
    saved = (prisma.databaseConfig.upsert as jest.Mock).mock.calls.at(-1)[0].create;
    expect(saved.host).toBe('https://abc.eu-west-1.aws.clickhouse.cloud');

    await upsertDBConfig({ ...validConfig, host: 'clickhouse.internal', port: '8123', secure: true } as any);
    saved = (prisma.databaseConfig.upsert as jest.Mock).mock.calls.at(-1)[0].create;
    expect(saved.host).toBe('https://clickhouse.internal');
    expect(saved).not.toHaveProperty('secure');

    await upsertDBConfig({ ...validConfig, host: 'clickhouse.internal', port: '8123' });
    saved = (prisma.databaseConfig.upsert as jest.Mock).mock.calls.at(-1)[0].create;
    expect(saved.host).toBe('clickhouse.internal');
  });

  it('persists the telemetry tables, and refuses a table name that is not an identifier', async () => {
    (asaw as jest.Mock).mockResolvedValue([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    await upsertDBConfig({ ...validConfig, tracesTable: 'my_spans', logsTable: 'otel_logs', metricsTable: 'my_metrics' } as any);
    const saved = (prisma.databaseConfig.upsert as jest.Mock).mock.calls.at(-1)[0].create;
    expect(saved.tracesTable).toBe('my_spans');
    expect(saved.logsTable).toBeNull();
    expect(saved.metricsTable).toBe('my_metrics');

    await expect(
      upsertDBConfig({ ...validConfig, tracesTable: 'spans; DROP TABLE x' } as any)
    ).rejects.toThrow('Traces table must be a table name');
  });

  it('coerces a numeric port to a string before persisting', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await upsertDBConfig({ ...validConfig, port: 8123 as any });
    expect(result).toBe('Added db details successfully');
  });

  it('creates new config with project (project upsert path)', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await upsertDBConfig(validConfig);
    expect(result).toBe('Added db details successfully');
    expect(migrations).toHaveBeenCalledWith('new-db');
  });

  it('creates config without project (no-project create path)', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    (getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.findFirst as jest.Mock)
      .mockResolvedValueOnce(null) // name uniqueness check
      .mockResolvedValueOnce(null); // check if existing (no-project path)
    (prisma.databaseConfig.create as jest.Mock).mockResolvedValue({ id: 'new-db' });
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: null });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await upsertDBConfig(validConfig);
    expect(result).toBe('Added db details successfully');
    expect(prisma.databaseConfig.create).toHaveBeenCalled();
  });

  it('updates existing config without project (no-project update path)', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    (getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.findFirst as jest.Mock)
      .mockResolvedValueOnce(null) // name uniqueness check
      .mockResolvedValueOnce({ id: 'existing-db' }); // existing no-project config
    (prisma.databaseConfig.update as jest.Mock).mockResolvedValue({ id: 'existing-db' });
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: null });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await upsertDBConfig(validConfig);
    expect(result).toBe('Added db details successfully');
    expect(prisma.databaseConfig.update).toHaveBeenCalled();
  });

  it('updates config when id is provided', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canEdit: true, canDelete: true, canShare: true }]) // checkPermissionForDbAction
      .mockResolvedValueOnce([null, { id: 'db1' }]); // upsert with id

    const result = await upsertDBConfig(validConfig, 'db1');
    expect(result).toBe('Updated db details successfully');
  });

  it('throws when upsert fails', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([new Error('DB error'), null]);
    await expect(upsertDBConfig(validConfig)).rejects.toThrow('DB error');
  });

  it('does not fail the save when environment binding projection throws', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});
    (prisma.telemetrySourceBinding.findUnique as jest.Mock).mockRejectedValue(
      new Error('binding table missing')
    );
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await upsertDBConfig(validConfig);
    expect(result).toBe('Added db details successfully');
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '[connectors] ClickHouse signal binding projection failed',
      expect.objectContaining({ databaseConfigId: 'new-db' })
    );
    consoleErrorSpy.mockRestore();
  });

  it('does not fail the save when connector projection throws', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([null, { id: 'new-db', projectId: 'project1' }]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});
    (prisma.connectorInstance.upsert as jest.Mock).mockRejectedValue(
      new Error('connector table missing')
    );
    const consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

    const result = await upsertDBConfig(validConfig);
    expect(result).toBe('Added db details successfully');
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '[connectors] ClickHouse connector projection failed',
      expect.objectContaining({ databaseConfigId: 'new-db' })
    );
    consoleErrorSpy.mockRestore();
  });

  it('throws when user lacks edit permission (covers line 509 in checkPermissionForDbAction)', async () => {
    // checkPermissionForDbAction(userId, id, "EDIT") internally calls asaw(prisma.findFirst)
    // mock that inner asaw to return a config with canEdit=false
    (asaw as jest.Mock).mockResolvedValueOnce([null, { canEdit: false, canDelete: true, canShare: true }]);
    await expect(upsertDBConfig(validConfig, 'db1')).rejects.toThrow(
      "User doesn't have permission to edit the database config"
    );
  });
});

describe('deleteDBConfig', () => {
  beforeEach(() => {
    (asaw as jest.Mock).mockResolvedValue([null, { canDelete: true }]);
    (prisma.databaseConfigUser.delete as jest.Mock).mockResolvedValue({});
    (prisma.databaseConfig.delete as jest.Mock).mockResolvedValue({});
  });

  it('deletes the db config and user link', async () => {
    const result = await deleteDBConfig('db1');
    expect(result).toBe('Deleted successfully!');
    expect(prisma.databaseConfig.delete).toHaveBeenCalledWith({ where: { id: 'db1' } });
  });

  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(deleteDBConfig('db1')).rejects.toThrow('Unauthorized');
  });

  it('throws when user lacks delete permission', async () => {
    (asaw as jest.Mock).mockResolvedValue([null, { canDelete: false }]);
    await expect(deleteDBConfig('db1')).rejects.toThrow(
      "User doesn't have permission to delete the database config"
    );
  });

  it('throws when db config not found', async () => {
    (asaw as jest.Mock).mockResolvedValue([null, null]);
    await expect(deleteDBConfig('nonexistent')).rejects.toThrow(
      "Database config doesn't exist"
    );
  });

  it('throws when checkPermission returns error', async () => {
    (asaw as jest.Mock).mockResolvedValue(['Permission error', null]);
    await expect(deleteDBConfig('db1')).rejects.toThrow('Permission error');
  });
});

describe('setCurrentDBConfig', () => {
  it('sets a new current db config (unsets old current)', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'new-db' });
    // The stored flag is read directly, not through the environment resolver.
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfigId: 'old-db',
    });
    (prisma.databaseConfigUser.update as jest.Mock).mockResolvedValue({});

    const result = await setCurrentDBConfig('new-db');
    expect(result).toBe('Current DB config set successfully!');
    expect(prisma.databaseConfigUser.update).toHaveBeenCalledTimes(2);
    expect(prisma.databaseConfigUser.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', isCurrent: true, databaseConfig: { projectId: 'project1' } },
      })
    );
    expect((prisma.databaseConfigUser.update as jest.Mock).mock.calls[0][0]).toEqual({
      where: { databaseConfigId_userId: { userId: 'u1', databaseConfigId: 'old-db' } },
      data: { isCurrent: false },
    });
  });

  it('flips the stored flag even when the request names an environment', async () => {
    requestHeaders = { 'x-shield360-environment': 'staging' };
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'new-db' });
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({ databaseConfigId: 'old-db' });
    (prisma.databaseConfigUser.update as jest.Mock).mockResolvedValue({});

    await setCurrentDBConfig('new-db');
    expect((prisma.databaseConfigUser.update as jest.Mock).mock.calls[0][0].where).toEqual({
      databaseConfigId_userId: { userId: 'u1', databaseConfigId: 'old-db' },
    });
  });

  it('sets current db config when no existing current', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'new-db' });
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfigUser.update as jest.Mock).mockResolvedValue({});

    const result = await setCurrentDBConfig('new-db');
    expect(result).toBe('Current DB config set successfully!');
    expect(prisma.databaseConfigUser.update).toHaveBeenCalledTimes(1);
  });

  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(setCurrentDBConfig('db1')).rejects.toThrow('Unauthorized');
  });

  it('scopes to orphaned configs when there is no current organization', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'new-db' });
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfigUser.update as jest.Mock).mockResolvedValue({});

    const result = await setCurrentDBConfig('new-db');
    expect(result).toBe('Current DB config set successfully!');
    expect(getCurrentProjectForOrganisation).not.toHaveBeenCalled();
    expect(prisma.databaseConfig.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'new-db', projectId: null } })
    );
  });

  it('rejects configs outside the current project', async () => {
    (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue(null);

    await expect(setCurrentDBConfig('other-project-db')).rejects.toThrow(
      "Database config doesn't exist in current project"
    );
  });
});

describe('shareDBConfig', () => {
  it('throws when no id or empty shareArray', async () => {
    await expect(shareDBConfig({ id: '', shareArray: [] })).rejects.toThrow(
      'No user to share!'
    );
  });

  it('throws when user is not authenticated', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    await expect(
      shareDBConfig({ id: 'db1', shareArray: [{ email: 'a@b.com' }] })
    ).rejects.toThrow('Unauthorized');
  });

  it('shares with existing user who has no access', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true, canEdit: true, canDelete: true }]) // checkPermissionForDbAction
      .mockResolvedValueOnce([null, { id: 'u2', email: 'other@example.com' }]) // user.findUnique
      .mockResolvedValueOnce([null, null]); // databaseConfigUser.findFirst (no existing)
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: null });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});

    const result = await shareDBConfig({
      id: 'db1',
      shareArray: [{ email: 'other@example.com' }],
    });
    expect(result).toHaveLength(1);
    expect(result[0][1]).toEqual({ success: true });
  });

  it('returns error when user already has access', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true }]) // checkPermissionForDbAction
      .mockResolvedValueOnce([null, { id: 'u2' }]) // user.findUnique
      .mockResolvedValueOnce([null, { id: 'existing-link' }]); // already has access

    const result = await shareDBConfig({
      id: 'db1',
      shareArray: [{ email: 'other@example.com' }],
    });
    expect(result[0][0]).toContain('Already shared');
    expect(result[0][1]).toEqual({ success: false });
  });

  it('creates invitation for non-existing user', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true, canEdit: true, canDelete: true }]) // checkPermissionForDbAction
      .mockResolvedValueOnce([null, null]) // user.findUnique (not found)
      .mockResolvedValueOnce([null, {}]); // databaseConfigInvitedUser.create

    const result = await shareDBConfig({
      id: 'db1',
      shareArray: [{ email: 'new@example.com' }],
    });
    expect(result[0][1]).toEqual({ success: true });
  });

  it('returns failure when invitation create fails', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true, canEdit: false, canDelete: false }])
      .mockResolvedValueOnce([null, null]) // user not found
      .mockResolvedValueOnce(['Create failed', null]); // invitation create error

    const result = await shareDBConfig({
      id: 'db1',
      shareArray: [{ email: 'new@example.com' }],
    });
    expect(result[0][1]).toEqual({ success: false });
  });

  it('throws when user lacks share permission', async () => {
    (asaw as jest.Mock).mockResolvedValueOnce([null, { canShare: false }]);

    await expect(
      shareDBConfig({ id: 'db1', shareArray: [{ email: 'new@example.com' }] })
    ).rejects.toThrow("User doesn't have permission to share the database config");
  });
});

describe('moveSharedDBConfigToDBUser', () => {
  it('returns early when error from findMany', async () => {
    (asaw as jest.Mock).mockResolvedValue(['DB error', null]);
    const result = await moveSharedDBConfigToDBUser('user@example.com', 'u1');
    expect(result).toBeUndefined();
  });

  it('returns early when no shared configs', async () => {
    (asaw as jest.Mock).mockResolvedValue([null, []]);
    const result = await moveSharedDBConfigToDBUser('user@example.com', 'u1');
    expect(result).toBeUndefined();
  });

  it('creates user entries from shared configs (has current config)', async () => {
    const sharedConfigs = [
      { databaseConfigId: 'db1', canDelete: false, canEdit: false, canShare: false },
    ];
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, sharedConfigs])
      .mockResolvedValueOnce([null, {}]); // createMany
    (prisma.databaseConfigUser.count as jest.Mock).mockResolvedValue(1); // has current

    await moveSharedDBConfigToDBUser('user@example.com', 'u1');
    expect(asaw).toHaveBeenCalledTimes(2);
  });

  it('sets first db config as current when user has no current', async () => {
    const sharedConfigs = [
      { databaseConfigId: 'db1', canDelete: false, canEdit: false, canShare: false },
    ];
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, sharedConfigs])
      .mockResolvedValueOnce([null, {}]); // createMany
    (prisma.databaseConfigUser.count as jest.Mock).mockResolvedValue(0); // no current
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({
      databaseConfigId: 'db1',
    });
    (prisma.databaseConfigUser.update as jest.Mock).mockResolvedValue({});

    await moveSharedDBConfigToDBUser('user@example.com', 'u1');
    expect(prisma.databaseConfigUser.update).toHaveBeenCalled();
  });
});

// SHIELD: demo — the shared demo user's email is public; nothing is shared with it.
describe('the shared demo user', () => {
  const saved = { ...process.env };
  const DEMO_USER = 'demouser_northwind01';
  beforeEach(() => {
    process.env.SHIELD360_EDITION = 'cloud';
    process.env.SHIELD360_DEMO_ORGANISATION_ID = 'demoorg_northwind01';
    process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('is never given a config by email', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true, canEdit: true, canDelete: true }]) // checkPermissionForDbAction
      .mockResolvedValueOnce([null, { id: DEMO_USER, email: 'visitor@demo.shield360.invalid' }]); // user.findUnique

    const result = await shareDBConfig({
      id: 'db1',
      shareArray: [{ email: 'visitor@demo.shield360.invalid' }],
    });
    expect(result[0]).toEqual(['This account cannot be invited or given access.', { success: false }]);
    expect(prisma.databaseConfigUser.create).not.toHaveBeenCalled();
    expect(asaw).toHaveBeenCalledTimes(2);
  });

  it('never turns pending shares into config links', async () => {
    await moveSharedDBConfigToDBUser('visitor@demo.shield360.invalid', DEMO_USER);
    expect(asaw).not.toHaveBeenCalled();
    expect(prisma.databaseConfigUser.createMany).not.toHaveBeenCalled();
  });

  it('leaves everyone else alone', async () => {
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, { canShare: true, canEdit: true, canDelete: true }])
      .mockResolvedValueOnce([null, { id: 'u2', email: 'other@example.com' }])
      .mockResolvedValueOnce([null, null]);
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: null });
    const result = await shareDBConfig({ id: 'db1', shareArray: [{ email: 'other@example.com' }] });
    expect(result[0][1]).toEqual({ success: true });
  });
});

describe('upsertDBConfig password at rest', () => {
  const ORIGINAL_ENV = process.env;
  const validConfig = {
    name: 'My DB',
    username: 'admin',
    host: 'clickhouse.example.com',
    port: '8123',
    database: 'default',
  };

  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV, SHIELD360_VAULT_ENCRYPTION_KEY: 'db-config-key' };
    // Self-hosted: the demo-user block above leaves SHIELD360_EDITION=cloud on the original env.
    delete process.env.SHIELD360_EDITION;
    (asaw as jest.Mock).mockImplementation(async (promise: Promise<unknown>) => [null, await promise]);
    (prisma.databaseConfig.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.databaseConfig.upsert as jest.Mock).mockResolvedValue({ id: 'db1', projectId: 'project1' });
    (prisma.databaseConfigUser.findFirst as jest.Mock).mockResolvedValue({ canEdit: true });
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  it('stores a new password encrypted, never as typed', async () => {
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: 'project1' });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});
    await upsertDBConfig({ ...validConfig, password: 'typed-secret' });

    const { create, update } = (prisma.databaseConfig.upsert as jest.Mock).mock.calls[0][0];
    for (const data of [create, update]) {
      expect(data.password).toMatch(/^enc:v1:/);
      expect(data.password).not.toContain('typed-secret');
      expect(openDatabaseConfigPassword(data.password)).toBe('typed-secret');
    }
  });

  it('stores an edited password encrypted on the update path', async () => {
    await upsertDBConfig({ ...validConfig, password: 'rotated-secret' }, 'db1');
    const { update } = (prisma.databaseConfig.upsert as jest.Mock).mock.calls[0][0];
    expect(update.password).toMatch(/^enc:v1:/);
    expect(openDatabaseConfigPassword(update.password)).toBe('rotated-secret');
  });

  it('leaves the stored password unchanged when the form sends none or the API mask', async () => {
    await upsertDBConfig({ ...validConfig, password: '****' }, 'db1');
    await upsertDBConfig({ ...validConfig, password: undefined }, 'db1');
    for (const call of (prisma.databaseConfig.upsert as jest.Mock).mock.calls) {
      expect('password' in call[0].update).toBe(false);
    }
  });

  it('stores the password encrypted on the no-project create path', async () => {
    (getCurrentOrganisation as jest.Mock).mockResolvedValue(null);
    (getCurrentProjectForOrganisation as jest.Mock).mockResolvedValue(null);
    (prisma.databaseConfig.create as jest.Mock).mockResolvedValue({ id: 'new-db' });
    (prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: null });
    (prisma.databaseConfigUser.create as jest.Mock).mockResolvedValue({});
    await upsertDBConfig({ ...validConfig, password: 'typed-secret' });
    const { data } = (prisma.databaseConfig.create as jest.Mock).mock.calls[0][0];
    expect(data.password).toMatch(/^enc:v1:/);
    expect(openDatabaseConfigPassword(data.password)).toBe('typed-secret');
  });
});
