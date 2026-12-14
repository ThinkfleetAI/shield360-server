// SHIELD: a signed-in request uses the current project's config for the
// environment in the header; API-key requests keep the key's own config.

jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  default: {
    databaseConfigUser: { findFirst: jest.fn() },
    databaseConfig: { findFirst: jest.fn() },
  },
}));
jest.mock('@/lib/organisation', () => ({
  getCurrentOrganisation: jest.fn(),
  getCurrentProjectForOrganisation: jest.fn(),
}));
let requestHeaders: Record<string, string> | null = {};
jest.mock('next/headers', () => ({
  headers: jest.fn(async () => {
    if (!requestHeaders) throw new Error('outside a request');
    const store = requestHeaders;
    return { get: (name: string) => store[name.toLowerCase()] ?? null };
  }),
}));
// SHIELD: 'sk-test' is a live key bound to 'db-key'; anything else is unknown.
jest.mock('@/lib/platform/api-keys', () => ({
  getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
    apiKey === 'sk-test' ? [null, { createdByUserId: 'key-owner', databaseConfigId: 'db-key' }] : [null, null]
  ),
}));
jest.mock('@/lib/session', () => ({ getCurrentUser: jest.fn() }));

import prisma from '@/lib/prisma';
import {
  readRequestedEnvironment,
  resolveDatabaseConfigForRequest,
} from '@/lib/tenancy/request-database';
import { resolveRequestAuth } from '@/helpers/server/auth';

const findLink = prisma.databaseConfigUser.findFirst as jest.Mock;
const findConfig = prisma.databaseConfig.findFirst as jest.Mock;

const production = { id: 'db-prod', projectId: 'p1', environment: 'production' };
const staging = { id: 'db-staging', projectId: 'p1', environment: 'staging' };

beforeEach(() => {
  jest.clearAllMocks();
  requestHeaders = {};
  findLink.mockResolvedValue(null);
  findConfig.mockResolvedValue(null);
});

describe('resolveDatabaseConfigForRequest', () => {
  it("returns the project's config for the requested environment", async () => {
    findLink.mockResolvedValueOnce({ databaseConfig: staging });

    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: 'staging' })
    ).resolves.toEqual(staging);
    expect(findLink).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1', databaseConfig: { projectId: 'p1', environment: 'staging' } },
      })
    );
    // The stored flag plays no part when an environment is named.
    expect(findLink.mock.calls[0][0].where).not.toHaveProperty('isCurrent');
  });

  it('normalizes the environment name before matching', async () => {
    findLink.mockResolvedValueOnce({ databaseConfig: staging });
    await resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: ' Staging ' });
    expect(findLink.mock.calls[0][0].where.databaseConfig.environment).toBe('staging');
  });

  it("refuses when the environment's config exists but the user was not given it", async () => {
    findConfig.mockResolvedValueOnce({ id: 'db-staging' });

    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u2', projectId: 'p1', environment: 'staging' })
    ).rejects.toThrow('You do not have access to this project\'s "staging" database');
  });

  it('errors instead of using another environment when the environment has no config', async () => {
    findLink
      .mockResolvedValueOnce(null) // no staging link
      .mockResolvedValueOnce({ databaseConfig: production }); // a production link exists

    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: 'staging' })
    ).rejects.toThrow('This project has no database for the "staging" environment');
  });

  it('returns undefined when the user has no config in the project at all', async () => {
    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: 'production' })
    ).resolves.toBeUndefined();
  });

  it('rejects an environment name that is not valid', async () => {
    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: '../prod' })
    ).rejects.toThrow('The selected environment name is not valid');
    expect(findLink).not.toHaveBeenCalled();
  });

  it('falls back to the stored current flag when no environment was sent', async () => {
    findLink.mockResolvedValueOnce({ databaseConfig: staging });

    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1' })
    ).resolves.toEqual(staging);
    expect(findLink.mock.calls[0][0].where).toEqual({
      userId: 'u1',
      isCurrent: true,
      databaseConfig: { projectId: 'p1' },
    });
  });

  it('uses production when no environment was sent and nothing is flagged current', async () => {
    findLink.mockResolvedValueOnce(null).mockResolvedValueOnce({ databaseConfig: production });

    await expect(
      resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1' })
    ).resolves.toEqual(production);
    expect(findLink.mock.calls[1][0].where).toEqual({
      userId: 'u1',
      databaseConfig: { projectId: 'p1', environment: 'production' },
    });
  });

  it('scopes every lookup to the given project', async () => {
    findLink.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    await resolveDatabaseConfigForRequest({ userId: 'u1', projectId: 'p1', environment: 'staging' });
    for (const [args] of findLink.mock.calls) {
      expect(args.where.databaseConfig.projectId).toBe('p1');
    }
    expect(findConfig.mock.calls[0][0].where.projectId).toBe('p1');
  });
});

describe('readRequestedEnvironment', () => {
  it('reads the environment header of a signed-in request', async () => {
    requestHeaders = { 'x-shield360-environment': 'staging' };
    await expect(readRequestedEnvironment()).resolves.toBe('staging');
  });

  it('is undefined when no environment was sent', async () => {
    await expect(readRequestedEnvironment()).resolves.toBeUndefined();
  });

  it('ignores the header on API-key requests, which use the key\'s own config', async () => {
    requestHeaders = {
      authorization: 'Bearer sk-test',
      'x-database-config-id': 'db-key',
      'x-shield360-environment': 'staging',
    };
    await expect(readRequestedEnvironment()).resolves.toBeUndefined();
  });

  // SHIELD: a header the key does not back is not an API-key binding.
  it('does not treat a forged binding as an API-key request', async () => {
    requestHeaders = {
      authorization: 'Bearer sk-test',
      'x-database-config-id': 'db-victim',
      'x-shield360-environment': 'staging',
    };
    await expect(readRequestedEnvironment()).resolves.toBe('staging');
  });

  it('is undefined outside a request', async () => {
    requestHeaders = null;
    await expect(readRequestedEnvironment()).resolves.toBeUndefined();
  });
});

describe('API-key requests', () => {
  it("keep the key's database config whatever environment the header names", async () => {
    const sent: Record<string, string> = {
      authorization: 'Bearer sk-test',
      'x-database-config-id': 'db-key',
      'x-shield360-environment': 'staging',
    };
    const request = {
      headers: { get: (name: string) => sent[name.toLowerCase()] ?? null },
    } as unknown as Request;

    const [err, auth] = await resolveRequestAuth(request);
    expect(err).toBeNull();
    expect(auth).toEqual({ databaseConfigId: 'db-key', userId: 'key-owner', via: 'apiKey' });
    expect(findLink).not.toHaveBeenCalled();
  });

  // SHIELD: a key for config A with a header naming config B, and a forged
  // header with no key, are both refused (never bound to B).
  it.each([
    ['a key bound to another config', { authorization: 'Bearer sk-test', 'x-database-config-id': 'db-victim' }],
    ['an unknown key', { authorization: 'Bearer stolen', 'x-database-config-id': 'db-key' }],
  ])('refuses %s', async (_label, sent: Record<string, string>) => {
    const request = {
      headers: { get: (name: string) => sent[name.toLowerCase()] ?? null },
    } as unknown as Request;
    const [err, auth] = await resolveRequestAuth(request);
    expect(err).toBe('Unauthorized');
    expect(auth).toBeNull();
  });
});
