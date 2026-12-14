jest.mock('@/utils/asaw', () => jest.fn());

import { getAllAgents, getAgentByInstanceId, updateAgentConfig, updateTlsConnection } from '@/lib/platform/fleet-hub/index';
import asaw from '@/utils/asaw';

// Use fake timers to skip the 2-second delay in updateAgentConfig
jest.useFakeTimers();

beforeEach(() => {
  jest.clearAllMocks();
  // fleet-hub uses asaw(fetch(...)) – need global.fetch to avoid ReferenceError
  global.fetch = jest.fn();
});

describe('getAllAgents', () => {
  it('returns agents data on success', async () => {
    const mockData = [{ id: 'agent-1', name: 'Collector' }];
    const mockResponse = { json: jest.fn().mockResolvedValue(mockData), ok: true };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await getAllAgents();
    expect(result.data).toEqual(mockData);
    expect(result.err).toBeUndefined();
  });

  it('returns err on fetch failure', async () => {
    (asaw as jest.Mock).mockResolvedValue([new Error('Network error'), null]);
    const result = await getAllAgents();
    expect(result.err).toBeDefined();
  });
});

describe('getAgentByInstanceId', () => {
  it('returns agent data for given id', async () => {
    const mockAgent = { id: 'agent-1', config: {} };
    const mockResponse = { ok: true, status: 200, json: jest.fn().mockResolvedValue(mockAgent) };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await getAgentByInstanceId('agent-1');
    expect(result.data).toEqual(mockAgent);
  });

  it('returns err on fetch failure', async () => {
    (asaw as jest.Mock).mockResolvedValue([new Error('Network error'), null]);
    const result = await getAgentByInstanceId('agent-1');
    expect(result.err).toBe('Network error');
    expect(result.status).toBe(502);
  });

  // The OpAMP server answers a collector it does not hold with a plain-text
  // 404. Parsing that as JSON threw, and the detail page rendered blank.
  it('reports a plain-text 404 as not found instead of throwing', async () => {
    const json = jest.fn().mockRejectedValue(new SyntaxError('Unexpected token'));
    const mockResponse = { ok: false, status: 404, json, text: jest.fn().mockResolvedValue('Agent not found\n') };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    await expect(getAgentByInstanceId('01a0f00e-3332-7ddf-b0ae-f922f2627e61')).resolves.toEqual({
      err: 'Agent not found',
      status: 404,
    });
    expect(json).not.toHaveBeenCalled();
  });

  it('reports a successful answer that is not JSON as a 502', async () => {
    const mockResponse = { ok: true, status: 200, json: jest.fn().mockRejectedValue(new SyntaxError('bad')) };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await getAgentByInstanceId('01a0f00e-3332-7ddf-b0ae-f922f2627e61');
    expect(result.status).toBe(502);
    expect(result.data).toBeUndefined();
  });
});

describe('OpAMP address and credential', () => {
  const saved = { url: process.env.SHIELD360_OPAMP_API_URL, token: process.env.OPAMP_API_TOKEN };
  afterEach(() => {
    if (saved.url === undefined) delete process.env.SHIELD360_OPAMP_API_URL;
    else process.env.SHIELD360_OPAMP_API_URL = saved.url;
    if (saved.token === undefined) delete process.env.OPAMP_API_TOKEN;
    else process.env.OPAMP_API_TOKEN = saved.token;
  });

  it('calls the configured OpAMP server with the API credential', async () => {
    process.env.SHIELD360_OPAMP_API_URL = 'http://s-control:8080/';
    process.env.OPAMP_API_TOKEN = 'test-credential';
    (asaw as jest.Mock).mockResolvedValue([null, { ok: true, status: 200, json: jest.fn().mockResolvedValue({}) }]);

    await getAgentByInstanceId('01a0f00e-3332-7ddf-b0ae-f922f2627e61');
    await getAllAgents();

    const calls = (global.fetch as jest.Mock).mock.calls;
    expect(calls[0][0]).toBe('http://s-control:8080/api/agent?id=01a0f00e-3332-7ddf-b0ae-f922f2627e61');
    expect(calls[1][0]).toBe('http://s-control:8080/api/agents');
    for (const [, init] of calls) {
      expect(init.headers.Authorization).toBe('Bearer test-credential');
    }
  });

  it('defaults to the local OpAMP server with no credential', async () => {
    delete process.env.SHIELD360_OPAMP_API_URL;
    delete process.env.OPAMP_API_TOKEN;
    (asaw as jest.Mock).mockResolvedValue([null, { ok: true, status: 200, json: jest.fn().mockResolvedValue({}) }]);

    await getAgentByInstanceId('a&b');

    const [url, init] = (global.fetch as jest.Mock).mock.calls[0];
    expect(url).toBe('http://127.0.0.1:8080/api/agent?id=a%26b');
    expect(init.headers.Authorization).toBeUndefined();
  });
});

describe('updateAgentConfig', () => {
  it('returns data on success (after timer resolves)', async () => {
    const mockResponse = { ok: true };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    // Use jest.advanceTimersByTimeAsync to properly handle async setTimeout
    const promise = updateAgentConfig('agent-1', '{"key":"value"}');
    await jest.advanceTimersByTimeAsync(2001);
    const result = await promise;
    expect(result.data).toBeDefined();
    expect(result.err).toBeUndefined();
  });

  it('returns err on fetch error', async () => {
    const mockError = new Error('Connection refused');
    mockError.message = 'Connection refused';
    (asaw as jest.Mock).mockResolvedValue([mockError, null]);

    const result = await updateAgentConfig('agent-1', '{}');
    expect(result.err).toBe('Connection refused');
    expect(result.status).toBe(500);
  });

  it('returns HTTP error when response is not ok', async () => {
    const mockResponse = { ok: false, status: 400, statusText: 'Bad Request', text: jest.fn().mockResolvedValue('Invalid config') };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await updateAgentConfig('agent-1', 'invalid');
    expect(result.err).toContain('Invalid config');
    expect(result.status).toBe(400);
  });

  it('uses "Failed to save configuration" fallback when err has no message', async () => {
    const errWithoutMessage = {};
    (asaw as jest.Mock).mockResolvedValue([errWithoutMessage, null]);

    const result = await updateAgentConfig('agent-1', '{}');
    expect(result.err).toBe('Failed to save configuration');
    expect(result.status).toBe(500);
  });

  it('uses HTTP status fallback when errorText is empty', async () => {
    const mockResponse = { ok: false, status: 503, statusText: 'Service Unavailable', text: jest.fn().mockResolvedValue('') };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await updateAgentConfig('agent-1', '{}');
    expect(result.err).toContain('503');
    expect(result.status).toBe(503);
  });
});

describe('updateTlsConnection', () => {
  it('returns data on success', async () => {
    const mockResponse = { ok: true };
    (asaw as jest.Mock).mockResolvedValue([null, mockResponse]);

    const result = await updateTlsConnection('agent-1', '1.2');
    expect(result.data).toBeDefined();
  });

  it('returns err on failure', async () => {
    (asaw as jest.Mock).mockResolvedValue([new Error('Connection error'), null]);
    const result = await updateTlsConnection('agent-1', '1.2');
    expect(result.err).toBeDefined();
  });
});
