/**
 * @jest-environment jsdom
 */
// The request helpers read the active scope only in the browser.
import { getData, postData, deleteData, getActiveDatabaseConfigId } from '@/utils/api';
import { useRootStore } from '@/store';
import { SHIELD360_CONTEXT_HEADERS } from '@/constants/shield360-context';
import { __clearTelemetryRequestCache } from '@/utils/telemetry-request-cache';

jest.mock('@/store', () => ({
  useRootStore: {
    getState: jest.fn(),
  },
}));

const makeFetchResponse = (ok: boolean, body: unknown, status?: number) => ({
  ok,
  status: status ?? (ok ? 200 : 400),
  text: jest.fn().mockResolvedValue(
    typeof body === 'string' ? body : JSON.stringify(body ?? null)
  ),
  json: jest.fn().mockResolvedValue(body),
});

const mockEmptyScope = () => {
  (useRootStore.getState as jest.Mock).mockReturnValue({
    organisation: {},
    project: {},
    databaseConfig: {},
  });
};

const mockSelectedScope = (databaseList = [
  { id: 'db-1', isCurrent: false },
  { id: 'db-2', isCurrent: true },
]) => {
  (useRootStore.getState as jest.Mock).mockReturnValue({
    organisation: { current: { id: 'org-1' } },
    project: { current: { id: 'project-1' } },
    databaseConfig: {
      list: databaseList,
    },
  });
};

describe('getData', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    mockEmptyScope();
  });

  it('makes a POST request by default', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { result: 'ok' }));
    await getData({ url: '/api/test' });
    expect(global.fetch).toHaveBeenCalledWith('/api/test', expect.objectContaining({ method: 'POST' }));
  });

  it('makes a GET request when specified', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    await getData({ url: '/api/test', method: 'GET' });
    expect(global.fetch).toHaveBeenCalledWith('/api/test', expect.objectContaining({ method: 'GET' }));
  });

  it('returns parsed JSON on success', async () => {
    const payload = { id: 1, name: 'Alice' };
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, payload));
    const result = await getData({ url: '/api/test', method: 'GET' });
    expect(result).toEqual(payload);
  });

  it('throws when response is not ok', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(false, 'Not Found'));
    await expect(getData({ url: '/api/test', method: 'GET' })).rejects.toThrow();
  });

  it('sends body when provided', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    await getData({ url: '/api/test', body: '{"x":1}' });
    expect(global.fetch).toHaveBeenCalledWith('/api/test', expect.objectContaining({ body: '{"x":1}' }));
  });

  it('sends JSON body and Content-Type header when data is provided', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    await getData({ url: '/api/test', data: { key: 'value' } });
    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(options.body).toBe(JSON.stringify({ key: 'value' }));
  });

  it('sends selected Shield360 context headers when state has active scope', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    mockSelectedScope();

    await getData({ url: '/api/test', method: 'GET' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers).toEqual({
      [SHIELD360_CONTEXT_HEADERS.organisationId]: 'org-1',
      [SHIELD360_CONTEXT_HEADERS.projectId]: 'project-1',
      [SHIELD360_CONTEXT_HEADERS.databaseConfigId]: 'db-2',
      [SHIELD360_CONTEXT_HEADERS.environment]: 'production',
    });
  });

  it('falls back to first database config when no current config is marked', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    mockSelectedScope([{ id: 'db-1' }, { id: 'db-2' }] as any);

    await getData({ url: '/api/test', method: 'GET' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers[SHIELD360_CONTEXT_HEADERS.databaseConfigId]).toBe('db-1');
  });

  it('ignores non-array databaseConfig.list when building context headers', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    (useRootStore.getState as jest.Mock).mockReturnValue({
      organisation: { current: { id: 'org-1' } },
      project: { current: { id: 'project-1' } },
      databaseConfig: { list: '<html>login</html>' },
    });

    await getData({ url: '/api/test', method: 'GET' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers[SHIELD360_CONTEXT_HEADERS.databaseConfigId]).toBeUndefined();
  });

  it('throws when a successful response is non-JSON (e.g. HTML login redirect)', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(true, '<!DOCTYPE html><html>login</html>')
    );
    await expect(getData({ url: '/api/db-config', method: 'GET' })).rejects.toThrow(
      /non-JSON/i
    );
  });

  it('makes a PUT request when specified', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    await getData({ url: '/api/test', method: 'PUT', data: { x: 1 } });
    expect(global.fetch).toHaveBeenCalledWith('/api/test', expect.objectContaining({ method: 'PUT' }));
  });

  it('throws using the object error fallback fields when the failed response is JSON', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { error: 'invalid input' }, 422)
    );
    await expect(getData({ url: '/api/test', method: 'GET' })).rejects.toThrow(
      'invalid input'
    );
  });

  it('falls back to a generic status message when the JSON error body has no known fields', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { unrelated: true }, 503)
    );
    await expect(getData({ url: '/api/test', method: 'GET' })).rejects.toThrow(
      'Request failed (503)'
    );
  });

  it('throws when a successful response body is empty', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, ''));
    await expect(getData({ url: '/api/test', method: 'GET' })).rejects.toThrow(
      /empty response/i
    );
  });

  it('includes the environment header and cache key when a current environment is set', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    (useRootStore.getState as jest.Mock).mockReturnValue({
      organisation: {},
      project: { currentEnvironment: 'staging' },
      databaseConfig: {},
    });

    await getData({ url: '/api/test', method: 'GET' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers).toEqual({
      [SHIELD360_CONTEXT_HEADERS.environment]: 'staging',
    });
  });

  it('caches cacheable telemetry URLs and issues a request signal via the abort controller', async () => {
    __clearTelemetryRequestCache();
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { ok: true }));

    await getData({ url: '/api/metrics/summary', method: 'GET' });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.signal).toBeInstanceOf(AbortSignal);
    __clearTelemetryRequestCache();
  });

  // SHIELD: production showed "signal is aborted without reason" on the
  // Telemetry list when a 30-day read ran past the old 15 s client timeout.
  describe('telemetry timeouts and cancellation', () => {
    const abortingFetch = () =>
      (global.fetch as jest.Mock).mockImplementation(
        (_url: string, options: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options.signal?.addEventListener('abort', () => {
              // What browsers reject with when abort() is called without a reason.
              reject(Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' }));
            });
          })
      );

    beforeEach(() => __clearTelemetryRequestCache());
    afterEach(() => {
      jest.useRealTimers();
      __clearTelemetryRequestCache();
    });

    it('waits 60 s, as long as the server cap, then says it took too long', async () => {
      jest.useFakeTimers();
      abortingFetch();
      const pending = getData({ url: '/api/telemetry/request', data: { limit: 25 } });
      const settled = pending.then(
        () => 'resolved',
        (err: Error) => err.message
      );

      await jest.advanceTimersByTimeAsync(59_000);
      expect((global.fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1_000);

      const message = await settled;
      expect(message).toBe('This took too long to load. Try a shorter range.');
      expect(message).not.toMatch(/signal is aborted/i);
    });

    it('stops the read when the caller cancels, and says so plainly', async () => {
      abortingFetch();
      const controller = new AbortController();
      const pending = getData({ url: '/api/telemetry/request', data: { limit: 25 }, signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toThrow('Search canceled. Change the range or filters, or try again.');
      expect((global.fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(true);
    });

    it('never passes a raw abort or engine error through', async () => {
      (global.fetch as jest.Mock).mockRejectedValueOnce(
        Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' })
      );
      await expect(getData({ url: '/api/telemetry/request', data: { a: 1 } })).rejects.toThrow(
        'This took too long to load. Try a shorter range.'
      );

      (global.fetch as jest.Mock).mockResolvedValueOnce(
        makeFetchResponse(false, { err: 'Code: 241. DB::Exception: Memory limit (total) exceeded. (MEMORY_LIMIT_EXCEEDED)' }, 500)
      );
      await expect(getData({ url: '/api/telemetry/request', data: { a: 2 } })).rejects.toThrow(
        'Telemetry could not be loaded. Try again, or a shorter range.'
      );
    });
  });
});

describe('postData', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    mockEmptyScope();
  });

  it('makes a POST request with JSON body', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { ok: true }));
    const data = { name: 'test' };
    await postData({ url: '/api/items', data });
    const [url, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('/api/items');
    expect(options.method).toBe('POST');
    expect(options.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(options.body).toBe(JSON.stringify(data));
  });

  it('merges JSON and Shield360 context headers', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { ok: true }));
    mockSelectedScope();

    await postData({ url: '/api/items', data: { name: 'test' } });

    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers).toEqual({
      'Content-Type': 'application/json',
      [SHIELD360_CONTEXT_HEADERS.organisationId]: 'org-1',
      [SHIELD360_CONTEXT_HEADERS.projectId]: 'project-1',
      [SHIELD360_CONTEXT_HEADERS.databaseConfigId]: 'db-2',
      [SHIELD360_CONTEXT_HEADERS.environment]: 'production',
    });
  });

  it('returns parsed JSON on success', async () => {
    const response = { created: true, id: '42' };
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, response));
    const result = await postData({ url: '/api/items', data: {} });
    expect(result).toEqual(response);
  });

  it('throws when response is not ok', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(false, 'Bad Request'));
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow();
  });

  it('throws using the object error fallback fields when the failed response is JSON', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { err: 'duplicate key' }, 409)
    );
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow(
      'duplicate key'
    );
  });

  it('falls back to the error field when err is absent', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { error: 'validation failed' }, 400)
    );
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow(
      'validation failed'
    );
  });

  it('falls back to the message field when err and error are absent', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { message: 'unauthorized' }, 401)
    );
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow(
      'unauthorized'
    );
  });

  it('falls back to a generic status message when the JSON error body has no known fields', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { unrelated: true }, 500)
    );
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow(
      'Request failed (500)'
    );
  });

  it('throws when a successful response body is empty', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, ''));
    await expect(postData({ url: '/api/items', data: {} })).rejects.toThrow(
      /empty response/i
    );
  });
});

describe('deleteData', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    mockEmptyScope();
  });

  it('makes a DELETE request to the given URL', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { deleted: true }));
    await deleteData({ url: '/api/items/1' });
    expect(global.fetch).toHaveBeenCalledWith('/api/items/1', {
      method: 'DELETE',
      headers: {},
    });
  });

  it('returns parsed JSON on success', async () => {
    const response = { deleted: true };
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, response));
    const result = await deleteData({ url: '/api/items/1' });
    expect(result).toEqual(response);
  });

  it('sends Shield360 context headers with DELETE requests', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, { deleted: true }));
    mockSelectedScope();

    await deleteData({ url: '/api/items/1' });

    expect(global.fetch).toHaveBeenCalledWith('/api/items/1', {
      method: 'DELETE',
      headers: {
        [SHIELD360_CONTEXT_HEADERS.organisationId]: 'org-1',
        [SHIELD360_CONTEXT_HEADERS.projectId]: 'project-1',
        [SHIELD360_CONTEXT_HEADERS.databaseConfigId]: 'db-2',
        [SHIELD360_CONTEXT_HEADERS.environment]: 'production',
      },
    });
  });

  it('throws when response is not ok', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(false, 'Not Found'));
    await expect(deleteData({ url: '/api/items/1' })).rejects.toThrow();
  });

  it('throws using the object error fallback fields when the failed response is JSON', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { message: 'cannot delete in-use item' }, 409)
    );
    await expect(deleteData({ url: '/api/items/1' })).rejects.toThrow(
      'cannot delete in-use item'
    );
  });

  it('falls back to the error field when err is absent', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { error: 'referenced elsewhere' }, 409)
    );
    await expect(deleteData({ url: '/api/items/1' })).rejects.toThrow(
      'referenced elsewhere'
    );
  });

  it('falls back to a generic status message when the JSON error body has no known fields', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(
      makeFetchResponse(false, { unrelated: true }, 500)
    );
    await expect(deleteData({ url: '/api/items/1' })).rejects.toThrow(
      'Request failed (500)'
    );
  });

  it('throws when a successful response body is empty', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, ''));
    await expect(deleteData({ url: '/api/items/1' })).rejects.toThrow(
      /empty response/i
    );
  });
});

// SHIELD: the database a request uses follows the environment the header shows.
describe('getActiveDatabaseConfigId', () => {
  const configs = [
    { id: 'db-prod', environment: 'production', isCurrent: true },
    { id: 'db-staging', environment: 'staging', isCurrent: false },
  ];
  const scope = (project: Record<string, unknown>, list: unknown = configs) => {
    (useRootStore.getState as jest.Mock).mockReturnValue({
      organisation: { current: { id: 'org-1' } },
      project: { current: { id: 'project-1' }, ...project },
      databaseConfig: { list },
    });
  };

  beforeEach(() => {
    window.localStorage.clear();
    global.fetch = jest.fn();
  });

  it("picks the selected environment's config, not the one flagged current", () => {
    scope({ currentEnvironment: 'staging' });
    expect(getActiveDatabaseConfigId()).toBe('db-staging');
  });

  it("uses the switcher's stored environment before the store has one", () => {
    window.localStorage.setItem('shield360:environment:project-1', 'staging');
    scope({});
    expect(getActiveDatabaseConfigId()).toBe('db-staging');
  });

  it('defaults to production when nothing is selected', () => {
    scope({});
    expect(getActiveDatabaseConfigId()).toBe('db-prod');
  });

  it("never falls back to another environment's config", () => {
    scope({ currentEnvironment: 'qa' });
    expect(getActiveDatabaseConfigId()).toBeUndefined();
  });

  it('prefers the config marked current when an old install has two in one environment', () => {
    scope({ currentEnvironment: 'production' }, [
      { id: 'a', environment: 'production', isCurrent: false },
      { id: 'b', environment: 'production', isCurrent: true },
    ]);
    expect(getActiveDatabaseConfigId()).toBe('b');
  });

  it('sends the environment and its config together', async () => {
    (global.fetch as jest.Mock).mockResolvedValue(makeFetchResponse(true, {}));
    scope({ currentEnvironment: 'staging' });
    await getData({ url: '/api/test', method: 'GET' });
    const [, options] = (global.fetch as jest.Mock).mock.calls[0];
    expect(options.headers[SHIELD360_CONTEXT_HEADERS.environment]).toBe('staging');
    expect(options.headers[SHIELD360_CONTEXT_HEADERS.databaseConfigId]).toBe('db-staging');
  });
});
