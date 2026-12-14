jest.mock('@/lib/platform/clickhouse/caller-tag', () => ({ tagQuery: jest.fn((q: string) => q) }));
jest.mock('@/lib/db-config', () => ({
  getDBConfigByUser: jest.fn(),
  getDBConfigById: jest.fn(),
  getDBConfigByIdInternal: jest.fn(),
  getDBConfigByIdForBackground: jest.fn(),
}));
jest.mock('@/lib/platform/clickhouse/clickhouse-client', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('@/utils/asaw', () => jest.fn());
jest.mock('@/lib/platform/openplait', () => ({
  executeOpenPlaitRead: jest.fn(),
}));

import { dataCollector, intelligenceDataCollector } from '@/lib/platform/common';
import { tagQuery } from '@/lib/platform/clickhouse/caller-tag';
import createClickhousePool from '@/lib/platform/clickhouse/clickhouse-client';
import asaw from '@/utils/asaw';
import { executeOpenPlaitRead } from '@/lib/platform/openplait';
import { AdapterError } from '@openplait/adapter-sdk';
import { Readable } from 'stream';

const mockDbConfig = { id: 'db-1', host: 'localhost', port: '8123' };

function makeClient(overrides: Partial<any> = {}) {
  return {
    query: jest.fn().mockResolvedValue({ json: jest.fn().mockResolvedValue([]) }),
    insert: jest.fn().mockResolvedValue({ query_id: 'qid' }),
    exec: jest.fn().mockResolvedValue({ query_id: 'qid' }),
    command: jest.fn().mockResolvedValue({ query_id: 'qid' }),
    ...overrides,
  };
}

beforeEach(() => {
  jest.resetAllMocks(); // Resets mockResolvedValueOnce queues between tests
  (tagQuery as jest.Mock).mockImplementation((q: string) => q);
});

describe('dataCollector', () => {
  describe('when DB config fetch fails', () => {
    it('returns err object when getDBConfigByUser fails', async () => {
      (asaw as jest.Mock).mockResolvedValue(['Connection error', null]);
      const result = await dataCollector({ query: 'SELECT 1' });
      expect(result.err).toBe('Connection error');
      expect(result.data).toEqual([]);
    });

    it('uses getDBConfigByIdForBackground when dbConfigId is provided', async () => {
      (asaw as jest.Mock).mockResolvedValue(['DB config error', null]);
      const result = await dataCollector({ query: 'SELECT 1' }, 'query', 'db-config-id');
      expect(result.err).toBe('DB config error');
    });
  });

  describe('query mode', () => {
    it('returns error when no query provided', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient]);

      const result = await dataCollector({}, 'query');
      expect(result.err).toBe('No query specified!');
    });

    it('does not acquire the legacy pool for read queries', async () => {
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, []]);

      const result = await dataCollector({ query: 'SELECT 1' });
      expect(result).toEqual({ err: null, data: [] });
      expect(createClickhousePool).not.toHaveBeenCalled();
      expect(executeOpenPlaitRead).toHaveBeenCalledWith({
        query: 'SELECT 1',
        dbConfig: mockDbConfig,
      });
    });

    it('tags every read with its caller, after the table rewrite', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockResolvedValue([]);
      (tagQuery as jest.Mock).mockImplementation((q: string) => `${q}\n/* s360 caller=test */`);
      await dataCollector({ query: 'SELECT 1' });
      expect((executeOpenPlaitRead as jest.Mock).mock.calls[0][0].query).toBe('SELECT 1\n/* s360 caller=test */');
    });

    it("reads the config's own telemetry tables when it names them", async () => {
      const custom = { ...mockDbConfig, tracesTable: 'spans', logsTable: 'app_logs', metricsTable: 'm' };
      (asaw as jest.Mock).mockResolvedValueOnce([null, custom]);
      (executeOpenPlaitRead as jest.Mock).mockResolvedValue([]);
      await dataCollector({ query: 'SELECT count() FROM otel_traces UNION ALL SELECT count() FROM otel_logs UNION ALL SELECT count() FROM otel_metrics_sum' });
      expect((executeOpenPlaitRead as jest.Mock).mock.calls[0][0].query).toBe(
        'SELECT count() FROM spans UNION ALL SELECT count() FROM app_logs UNION ALL SELECT count() FROM m_sum'
      );
    });

    it('rewrites direct reads too, but never a command (migrations keep the defaults)', async () => {
      const custom = { ...mockDbConfig, tracesTable: 'spans' };
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock).mockImplementation(async (p: Promise<unknown>) => [null, await p]);
      (mockPool.acquire as jest.Mock).mockResolvedValue(mockClient);
      const { getDBConfigByIdForBackground } = jest.requireMock('@/lib/db-config');
      getDBConfigByIdForBackground.mockResolvedValue(custom);

      await intelligenceDataCollector({ query: 'SELECT * FROM otel_traces' }, 'query', 'db-1');
      expect(mockClient.query.mock.calls[0][0].query).toBe('SELECT * FROM spans');

      await intelligenceDataCollector({ query: 'ALTER TABLE otel_traces ADD COLUMN x String' }, 'command', 'db-1');
      expect(mockClient.command.mock.calls[0][0].query).toBe('ALTER TABLE otel_traces ADD COLUMN x String');
    });

    it('passes bound parameters and the abort signal to OpenPlait', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockResolvedValue([]);
      const controller = new AbortController();

      await dataCollector({
        query: 'SELECT {shield360_f0:String}',
        query_params: { shield360_f0: 'v' },
        abort_signal: controller.signal,
      });

      expect(executeOpenPlaitRead).toHaveBeenCalledWith({
        query: 'SELECT {shield360_f0:String}',
        dbConfig: mockDbConfig,
        parameters: { shield360_f0: 'v' },
        abortSignal: controller.signal,
      });
    });

    it('returns OpenPlait execution errors', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(new Error('query failed'));

      const result = await dataCollector({ query: 'SELECT 1' });
      expect(result.err).toBe('query failed');
      expect(result.data).toEqual([]);
    });

    // OpenPlait wraps the database's error in an AdapterError whose own
    // message is generic; the reason is in the cause. Going through `asaw`
    // reduced that to "AdapterError: ClickHouse query execution failed." and
    // lost the cause, so the missing-table guard never matched and Telemetry
    // showed a database error on a tenant that simply had no traces yet.
    it('carries the cause of an OpenPlait AdapterError, not just the wrapper', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
          cause: new Error('Memory limit (for query) exceeded: would use 9.31 GiB'),
        })
      );

      const result = await dataCollector({ query: 'SELECT count() FROM otel_traces' });
      // SHIELD: a per-query cap reads as a range too large, never the engine's text.
      expect(result.err).toBe('This range is too large to load. Try a shorter range.');
      expect(result.data).toEqual([]);
    });

    it('carries the cause of an OpenPlait AdapterError that is not a cap', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
          cause: new Error('Syntax error: failed at position 8'),
        })
      );

      const result = await dataCollector({ query: 'SELECT count() FROM otel_traces' });
      expect(result.err).toContain('ClickHouse query execution failed.');
      expect(result.err).toContain('Syntax error');
    });

    // SHIELD: production, an agent's Dashboard and Monitoring tabs over 3M.
    it('answers a read refused by the rows cap in plain words', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
          cause: Object.assign(
            new Error(
              "Limit for rows (controlled by 'max_rows_to_read' setting) exceeded, max rows: 10.00 million, current rows: 11.99 million"
            ),
            { code: '158', type: 'TOO_MANY_ROWS' }
          ),
        })
      );

      const result = await dataCollector({ query: 'SELECT count() FROM otel_traces' });
      expect(result).toEqual({ err: 'This range is too large to load. Try a shorter range.', data: [] });
    });

    it('answers a missing otel table from OpenPlait as an empty result', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
          cause: Object.assign(
            new Error(
              "Unknown table expression identifier 'shield360_t_abc.otel_traces' in scope SELECT * FROM shield360_t_abc.otel_traces"
            ),
            { code: '60', type: 'UNKNOWN_TABLE' }
          ),
        })
      );

      const result = await dataCollector({ query: 'SELECT * FROM otel_traces' });
      expect(result).toEqual({ err: null, data: [] });
    });

    // SHIELD: a database the span-environment migration has not reached has
    // no SpanEnvironment column; the read is retried against the map.
    it('retries an environment filter against the attribute map when the column is missing', async () => {
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock)
        .mockRejectedValueOnce(
          new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
            cause: new Error(
              "Code: 47. DB::Exception: Unknown expression or table expression identifier 'SpanEnvironment' in scope SELECT count() FROM otel_traces. (UNKNOWN_IDENTIFIER)"
            ),
          })
        )
        .mockResolvedValueOnce([{ c: 3 }]);

      const query =
        "SELECT count() AS c FROM otel_traces WHERE (ResourceAttributes['deployment.environment'] IN ('prod') OR SpanEnvironment IN ('prod'))";
      const result = await dataCollector({ query });

      expect(result).toEqual({ err: null, data: [{ c: 3 }] });
      expect(executeOpenPlaitRead).toHaveBeenCalledTimes(2);
      expect((executeOpenPlaitRead as jest.Mock).mock.calls[1][0].query).toBe(
        "SELECT count() AS c FROM otel_traces WHERE (ResourceAttributes['deployment.environment'] IN ('prod') OR SpanAttributes['gen_ai.environment'] IN ('prod'))"
      );
    });

    // Integration of #364 with #365 and #361: the retry reads the config's own
    // traces table, and a retry refused by a per-query cap is said plainly.
    it("retries against the config's own traces table and words a capped retry plainly", async () => {
      const custom = { ...mockDbConfig, tracesTable: 'spans' };
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, custom])
        .mockResolvedValueOnce([null, custom]);
      (executeOpenPlaitRead as jest.Mock)
        .mockRejectedValueOnce(
          new Error("Missing columns: 'SpanEnvironment' while processing query")
        )
        .mockRejectedValueOnce(
          new Error("Code: 158. DB::Exception: Limit for rows (controlled by 'max_rows_to_read' setting) exceeded. (TOO_MANY_ROWS)")
        );

      const result = await dataCollector({
        query: "SELECT count() AS c FROM otel_traces WHERE (ResourceAttributes['deployment.environment'] IN ('prod') OR SpanEnvironment IN ('prod'))",
      });

      expect((executeOpenPlaitRead as jest.Mock).mock.calls[0][0].query).toBe(
        "SELECT count() AS c FROM spans WHERE (ResourceAttributes['deployment.environment'] IN ('prod') OR SpanEnvironment IN ('prod'))"
      );
      expect((executeOpenPlaitRead as jest.Mock).mock.calls[1][0].query).toBe(
        "SELECT count() AS c FROM spans WHERE (ResourceAttributes['deployment.environment'] IN ('prod') OR SpanAttributes['gen_ai.environment'] IN ('prod'))"
      );
      expect(result).toEqual({ err: 'This range is too large to load. Try a shorter range.', data: [] });
    });

    it('does not retry other failures of an environment-filtered read', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new Error(
          "Unknown expression identifier 'Nope' in scope SELECT 1. Maybe you meant: ['SpanEnvironment']"
        )
      );

      const result = await dataCollector({
        query: "SELECT 1 FROM otel_traces WHERE SpanEnvironment IN ('prod') AND Nope = 1",
      });

      expect(result.err).toContain("identifier 'Nope'");
      expect(executeOpenPlaitRead).toHaveBeenCalledTimes(1);
    });

    it('does not excuse a missing application table from OpenPlait', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce(
        new AdapterError('EXECUTION_FAILED', 'ClickHouse query execution failed.', {
          cause: new Error(
            "Unknown table expression identifier 'shield360_t_abc.shield360_prompts' in scope SELECT 1"
          ),
        })
      );

      const result = await dataCollector({ query: 'SELECT 1 FROM shield360_prompts' });
      expect(result.err).toContain('shield360_prompts');
      expect(result.data).toEqual([]);
    });

    it('executes query and returns json data on success', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockResolvedValueOnce([{ col: 1 }]);

      const result = await dataCollector({ query: 'SELECT 1' });
      expect(result.data).toEqual([{ col: 1 }]);
      expect(result.err).toBeNull();
    });

    it('applies readonly setting when enable_readonly is true', async () => {
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, []]);

      const result = await dataCollector({ query: 'SELECT 1', enable_readonly: true });
      expect(result.data).toEqual([]);
    });

    it('returns error fallback when the OpenPlait read rejects with a string', async () => {
      (asaw as jest.Mock).mockResolvedValueOnce([null, mockDbConfig]);
      (executeOpenPlaitRead as jest.Mock).mockRejectedValueOnce('query failed');

      const result = await dataCollector({ query: 'SELECT 1' });
      expect(result.err).toBe('query failed');
    });
  });

  describe('client acquisition failures (native ClickHouse path)', () => {
    it('returns the error when clickhousePool.acquire() fails', async () => {
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce(['acquire failed', null]);

      const result = await dataCollector({ table: 'test_table', values: [{ col: 1 }] }, 'insert');
      expect(result.err).toBe('acquire failed');
      expect(result.data).toEqual([]);
    });

    it('returns an unavailable-client error when acquire resolves without a client', async () => {
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, null]);

      const result = await dataCollector({ table: 'test_table', values: [{ col: 1 }] }, 'insert');
      expect(result.err).toBe('Clickhouse client is not available!');
      expect(result.data).toEqual([]);
    });
  });

  describe('insert mode', () => {
    it('returns error when no table provided', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient]);

      const result = await dataCollector({ values: [{ col: 1 }] }, 'insert');
      expect(result.err).toBe('No table specified!');
    });

    it('performs insert and returns data on success', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      const insertResult = { query_id: 'qid-123' };
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, insertResult]); // client.insert succeeds

      const result = await dataCollector({ table: 'test_table', values: [{ col: 1 }] }, 'insert');
      expect(result.data).toBe(insertResult);
    });

    it('includes clickhouse_settings in insert params when provided', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, { query_id: 'qid' }]);

      await dataCollector(
        { table: 'test_table', values: [{ col: 1 }], clickhouse_settings: { async_insert: '1' } as any },
        'insert'
      );
      const callArg = mockClient.insert.mock.calls[0][0];
      expect(callArg.clickhouse_settings).toEqual({ async_insert: '1' });
    });

    it('returns error fallback when insert fails', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce(['insert failed', null]);

      const result = await dataCollector({ table: 'test_table', values: [{ col: 1 }] }, 'insert');
      expect(result.err).toBeTruthy();
    });
  });

  describe('exec mode', () => {
    it('returns error when no query provided', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient]);

      const result = await dataCollector({}, 'exec');
      expect(result.err).toBe('No query specified!');
    });

    it('performs exec and returns data on success', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      const execResult = { query_id: 'exec-qid' };
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, execResult]);

      const result = await dataCollector({ query: 'CREATE TABLE t (c UInt8)' }, 'exec');
      expect(result.data).toEqual(execResult);
    });

    // An unread exec stream keeps its socket busy until the server closes it,
    // and the client warns "socket was closed or ended before the response was
    // fully read" for each one. The stream must be read to the end, and not
    // handed to callers, before the client goes back to the pool.
    it('reads the exec response stream to the end and does not return it', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      const stream = Readable.from(['a', 'b']);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, { query_id: 'exec-qid', stream }]);

      const result = await dataCollector({ query: 'ALTER TABLE t DELETE WHERE 1' }, 'exec');
      expect(result.data).toEqual({ query_id: 'exec-qid' });
      expect(stream.readableEnded).toBe(true);
    });

    it('returns the error when the exec response stream fails', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      const stream = new Readable({
        read() {
          this.destroy(new Error('connection reset'));
        },
      });
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, { query_id: 'exec-qid', stream }]);

      const result = await dataCollector({ query: 'ALTER TABLE t DELETE WHERE 1' }, 'exec');
      expect(result.err).toContain('connection reset');
      expect(mockPool.release).toHaveBeenCalledWith(mockClient);
    });

    it('returns error fallback when exec fails', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce(['exec failed', null]);

      const result = await dataCollector({ query: 'CREATE TABLE t (c UInt8)' }, 'exec');
      expect(result.err).toBeTruthy();
    });
  });

  describe('command mode', () => {
    it('returns error when no query provided', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient]);

      const result = await dataCollector({}, 'command');
      expect(result.err).toBe('No query specified!');
    });

    it('returns success message when command result has query_id', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, { query_id: 'cmd-qid' }]);

      const result = await dataCollector({ query: 'DROP TABLE IF EXISTS t' }, 'command');
      expect(result.data).toBe('Query executed successfully!');
    });

    it('returns error fallback when command result has no query_id', async () => {
      const mockClient = makeClient();
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce([null, {}]); // no query_id

      const result = await dataCollector({ query: 'DROP TABLE IF EXISTS t' }, 'command');
      expect(result.err).toBeTruthy();
    });
  });

  describe('error handling', () => {
    it('returns ClickHouse error when createClickhousePool throws', async () => {
      (asaw as jest.Mock).mockResolvedValue([null, mockDbConfig]);
      (createClickhousePool as jest.Mock).mockImplementation(() => {
        throw new Error('Connection refused');
      });

      const result = await dataCollector(
        { table: 'test_table', values: [{ col: 1 }] },
        'insert'
      );
      expect(result.err).toContain('ClickHouse Query Error');
      expect(result.err).toContain('Connection refused');
    });
  });

  describe('ping mode', () => {
    it('returns err when ping query fails', async () => {
      const mockClient = makeClient({
        query: jest.fn().mockResolvedValue(null),
      });
      const mockPool = { acquire: jest.fn(), release: jest.fn() };
      (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
      (asaw as jest.Mock)
        .mockResolvedValueOnce([null, mockDbConfig])
        .mockResolvedValueOnce([null, mockClient])
        .mockResolvedValueOnce(['ping failed', null]);

      const result = await dataCollector({ query: 'SELECT 1' }, 'ping');
      expect(result.err).toBe('ping failed');
    });
  });
});

describe('intelligenceDataCollector', () => {
  it('uses the native ClickHouse client instead of OpenPlait for intelligence reads', async () => {
    const json = jest.fn();
    const resultSet = { json };
    const mockClient = makeClient({ query: jest.fn().mockResolvedValue(resultSet) });
    const mockPool = { acquire: jest.fn(), release: jest.fn() };
    (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, mockDbConfig])
      .mockResolvedValueOnce([null, mockClient])
      .mockResolvedValueOnce([null, resultSet])
      .mockResolvedValueOnce([null, [{ total: 1 }]]);

    const result = await intelligenceDataCollector({ query: 'SELECT count() AS total FROM shield360_agents_summary' });

    expect(result).toEqual({ err: null, data: [{ total: 1 }] });
    expect(createClickhousePool).toHaveBeenCalledWith(mockDbConfig);
    expect(mockClient.query).toHaveBeenCalled();
    expect(executeOpenPlaitRead).not.toHaveBeenCalled();
    expect(mockPool.release).toHaveBeenCalledWith(mockClient);
  });

  it('returns an error when no query is provided (native query mode does not early-return through OpenPlait)', async () => {
    const mockClient = makeClient();
    const mockPool = { acquire: jest.fn(), release: jest.fn() };
    (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, mockDbConfig])
      .mockResolvedValueOnce([null, mockClient]);

    const result = await intelligenceDataCollector({}, 'query');

    expect(result.err).toBe('No query specified!');
    expect(executeOpenPlaitRead).not.toHaveBeenCalled();
  });

  it('applies readonly clickhouse_settings on the native query when enable_readonly is true', async () => {
    const mockClient = makeClient();
    const mockPool = { acquire: jest.fn(), release: jest.fn() };
    (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, mockDbConfig])
      .mockResolvedValueOnce([null, mockClient])
      .mockResolvedValueOnce([null, { json: jest.fn().mockResolvedValue([{ total: 2 }]) }])
      .mockResolvedValueOnce([null, [{ total: 2 }]]);

    await intelligenceDataCollector({ query: 'SELECT 1', enable_readonly: true });

    const callArg = mockClient.query.mock.calls[0][0];
    expect(callArg.clickhouse_settings).toEqual({ readonly: '1' });
  });

  it('passes settings, bound parameters and the abort signal to the native client', async () => {
    const mockClient = makeClient();
    const mockPool = { acquire: jest.fn(), release: jest.fn() };
    (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, mockDbConfig])
      .mockResolvedValueOnce([null, mockClient])
      .mockResolvedValueOnce([null, { json: jest.fn().mockResolvedValue([]) }])
      .mockResolvedValueOnce([null, []]);
    const controller = new AbortController();

    await intelligenceDataCollector({
      query: 'SELECT {shield360_f0:String}',
      query_params: { shield360_f0: 'v' },
      abort_signal: controller.signal,
      clickhouse_settings: { readonly: '1', max_execution_time: 60 },
    });

    const callArg = mockClient.query.mock.calls[0][0];
    expect(callArg.query_params).toEqual({ shield360_f0: 'v' });
    expect(callArg.abort_signal).toBe(controller.signal);
    expect(callArg.clickhouse_settings).toEqual({ readonly: '1', max_execution_time: 60 });
  });

  it('defaults to an empty data array when the native query resolves without rows', async () => {
    const mockClient = makeClient({
      query: jest.fn().mockResolvedValue({ json: jest.fn().mockResolvedValue(null) }),
    });
    const mockPool = { acquire: jest.fn(), release: jest.fn() };
    (createClickhousePool as jest.Mock).mockReturnValue(mockPool);
    (asaw as jest.Mock)
      .mockResolvedValueOnce([null, mockDbConfig])
      .mockResolvedValueOnce([null, mockClient])
      .mockResolvedValueOnce([null, { json: jest.fn().mockResolvedValue(null) }])
      .mockResolvedValueOnce([null, null]);

    const result = await intelligenceDataCollector({ query: 'SELECT 1' });

    expect(result).toEqual({ err: null, data: [] });
  });
});
