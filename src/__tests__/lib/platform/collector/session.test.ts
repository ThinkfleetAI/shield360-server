/**
 * @jest-environment node
 */
// SHIELD: install keys and collector policy use the selected environment's
// database, and say so when that environment has none.

jest.mock('@/lib/session', () => ({ getCurrentUser: jest.fn() }));
jest.mock('@/lib/db-config', () => ({ getDBConfigByUser: jest.fn() }));
jest.mock('@/lib/tenancy/request-database', () => ({
  DatabaseSelectionError: class DatabaseSelectionError extends Error {},
}));

import { getCurrentUser } from '@/lib/session';
import { getDBConfigByUser } from '@/lib/db-config';
import { DatabaseSelectionError } from '@/lib/tenancy/request-database';
import { requireCollectorSession } from '@/lib/platform/collector/session';

beforeEach(() => {
  jest.clearAllMocks();
  (getCurrentUser as jest.Mock).mockResolvedValue({ id: 'u1' });
});

describe('requireCollectorSession', () => {
  it("binds to the config the request's environment resolves to", async () => {
    (getDBConfigByUser as jest.Mock).mockResolvedValue({ id: 'db-staging' });
    const [denied, session] = await requireCollectorSession();
    expect(denied).toBeNull();
    expect(session).toEqual({ userId: 'u1', databaseConfigId: 'db-staging' });
    expect(getDBConfigByUser).toHaveBeenCalledWith(true);
  });

  it('names the environment when it has no database', async () => {
    (getDBConfigByUser as jest.Mock).mockRejectedValue(
      new DatabaseSelectionError('This project has no database for the "staging" environment.')
    );
    const [denied, session] = await requireCollectorSession();
    expect(session).toBeNull();
    expect(denied?.status).toBe(404);
    await expect(denied?.json()).resolves.toEqual({
      err: 'This project has no database for the "staging" environment.',
    });
  });

  it('does not echo unexpected errors', async () => {
    (getDBConfigByUser as jest.Mock).mockRejectedValue(new Error('connection refused at 10.0.0.1'));
    const [denied] = await requireCollectorSession();
    await expect(denied?.json()).resolves.toEqual({ err: 'No database config present!' });
  });
});
