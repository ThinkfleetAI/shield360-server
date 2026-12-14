// SHIELD: these suites pin the otel_traces reads; the rollup and index paths
// have their own suites (telemetry/trace-rollups*.test.ts).
jest.mock("@/lib/platform/telemetry/trace-rollups/reads", () => ({
	countFromRollups: jest.fn(async () => null),
	summaryFromRollups: jest.fn(async () => null),
	aggregateFromRollups: jest.fn(async () => null),
	costByApplicationFromRollups: jest.fn(async () => null),
	rollupReadsEnabled: () => false,
}));
jest.mock("@/lib/platform/telemetry/trace-rollups/index-keys", () => ({ indexKeyPlan: jest.fn(async () => null) }));
jest.mock('@/lib/db-config', () => ({
  getDBConfigByIdForBackground: jest.fn().mockResolvedValue({
    host: 'clickhouse',
    port: '8123',
    database: 'shield360',
  }),
  getDBConfigByUser: jest.fn(),
}));
jest.mock('@/lib/prisma', () => ({
  __esModule: true,
  default: {
    databaseConfig: {
      findFirst: jest.fn().mockResolvedValue({ id: 'platform-db' }),
    },
    collectorDevice: {
      findMany: jest.fn().mockResolvedValue([]),
    },
  },
}));
jest.mock('@/lib/platform/common', () => {
  const collector = jest.fn();
  return {
    dataCollector: collector,
    connectorDataCollector: collector,
    connectorReadDataCollector: collector,
    intelligenceDataCollector: collector,
    OTEL_TRACES_TABLE_NAME: 'otel_traces',
  };
});

import {
  getGroupByExpression,
  getRequestPerTime,
  getTotalRequests,
  getAverageRequestDuration,
  getRequestsConfig,
  getRequests,
  getTraceSummaries,
  getTraceSummarySeries,
  getRequestViaSpanId,
  getRequestViaTraceId,
  getHeirarchyViaSpanId,
  getRequestExist,
  getAttributeKeys,
  getGroupedRequests,
} from '@/lib/platform/request/index';
import { dataCollector } from '@/lib/platform/common';
import { getDBConfigByIdForBackground } from '@/lib/db-config';
import prisma from '@/lib/prisma';

const baseParams = {
  timeLimit: {
    start: new Date('2024-01-01'),
    end: new Date('2024-01-31'),
    type: '1M',
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.INIT_DB_HOST = 'clickhouse';
  process.env.INIT_DB_PORT = '8123';
  process.env.INIT_DB_DATABASE = 'shield360';
  (getDBConfigByIdForBackground as jest.Mock).mockResolvedValue({
    host: 'clickhouse',
    port: '8123',
    database: 'shield360',
  });
  (prisma.collectorDevice.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.databaseConfig.findFirst as jest.Mock).mockResolvedValue({ id: 'platform-db' });
  (dataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
});

describe('getRequestPerTime', () => {
  it('asks the ingest series first and scans otel_traces when they do not cover the window', async () => {
    await getRequestPerTime(baseParams);
    // Coverage probe, then the scan.
    expect(dataCollector).toHaveBeenCalledTimes(2);
    const probe = (dataCollector as jest.Mock).mock.calls[0][0].query;
    expect(probe).toContain('shield360.span.calls');
    const { query } = (dataCollector as jest.Mock).mock.calls[1][0];
    expect(query).toContain('otel_traces');
    expect(query).toContain('total');
    expect(query).toContain('request_time');
    expect(query).toContain('GROUP BY');
  });

  it('answers from the ingest series when they cover the window', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ first_point: '2024-01-01 00:00:30.000000000', last_point: '2024-01-30 23:59:30.000000000' }], err: null })
      .mockResolvedValueOnce({ data: [{ total: 7, request_time: '2024/01/01 00:00' }], err: null });

    const result = await getRequestPerTime(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(2);
    expect((dataCollector as jest.Mock).mock.calls[1][0].query).toContain('otel_metrics_sum');
    expect(result.data).toEqual([{ total: 7, request_time: '2024/01/01 00:00' }]);
  });
});

describe('getGroupByExpression', () => {
  it('returns predefined group-by expressions', () => {
    expect(getGroupByExpression('model')).toBe("SpanAttributes['gen_ai.request.model']");
    expect(getGroupByExpression('provider')).toBe("SpanAttributes['gen_ai.provider.name']");
  });

  it('builds safe span/resource/field group-by expressions', () => {
    expect(getGroupByExpression('custom.key')).toBe("SpanAttributes['custom.key']");
    expect(getGroupByExpression("SpanAttributes:o'malley")).toBe("SpanAttributes['o\\'malley']");
    expect(getGroupByExpression('ResourceAttributes:service.name')).toBe("ResourceAttributes['service.name']");
    expect(getGroupByExpression('Field:Duration')).toBe('Duration');
  });

  it('rejects empty and unsupported field group-by inputs', () => {
    expect(getGroupByExpression('')).toBeNull();
    expect(getGroupByExpression('SpanAttributes:   ')).toBeNull();
    expect(getGroupByExpression('Field:Duration;DROP')).toBeNull();
  });
});

describe('getTotalRequests', () => {
  it('builds JOIN query for current/previous comparison', async () => {
    await getTotalRequests(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('total_requests');
    expect(query).toContain('JOIN');
    expect(query).toContain('previous_total_requests');
  });
});

describe('getAverageRequestDuration', () => {
  it('builds JOIN query for duration comparison', async () => {
    await getAverageRequestDuration(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('average_duration');
    expect(query).toContain('JOIN');
    expect(query).toContain('previous_average_duration');
  });
});

describe('getRequestsConfig', () => {
  it('queries providers, models, traceTypes, applicationNames, environments', async () => {
    await getRequestsConfig(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('providers');
    expect(query).toContain('models');
    expect(query).toContain('totalRows');
    expect(query).toContain('services');
    // Provider dropdown folds the current OTel key and the legacy fallback.
    expect(query).toContain("gen_ai.provider.name");
    expect(query).toContain("gen_ai.system");
  });
});

describe('getRequests', () => {
	it("reads a hosted tenant's own traces table, as the tenant, with no predicate", async () => {
		(getDBConfigByIdForBackground as jest.Mock).mockResolvedValue({
			host: 'clickhouse',
			port: '8123',
			database: 'shield360_t_acme',
		});
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({ data: [{ total: 2 }], err: null })
			.mockResolvedValueOnce({ data: [], err: null });

		await getRequests({ ...baseParams, databaseConfigId: 'tenant-db' });

		const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
		expect(countQuery).toContain('`shield360_t_acme`.`otel_traces`');
		expect(countQuery).not.toContain('shield360.collector.id');
		// The tenant's database is the boundary: the read runs as the caller
		// on the caller's own config, never on the platform's.
		expect(dataCollector).toHaveBeenNthCalledWith(
			1,
			expect.any(Object),
			'query',
			'tenant-db'
		);
		expect(prisma.collectorDevice.findMany).not.toHaveBeenCalled();
		expect(prisma.databaseConfig.findFirst).not.toHaveBeenCalled();
	});

	it('keeps the selected database configuration on every ClickHouse read', async () => {
		(dataCollector as jest.Mock)
			.mockResolvedValueOnce({ data: [{ total: 1 }], err: null })
			.mockResolvedValueOnce({ data: [], err: null });

		await getRequests({ ...baseParams, databaseConfigId: 'db-1' });

		expect(dataCollector).toHaveBeenNthCalledWith(
			1,
			expect.any(Object),
			'query',
			'db-1'
		);
		expect(dataCollector).toHaveBeenNthCalledWith(
			2,
			expect.any(Object),
			'query',
			'db-1'
		);
	});

  // SHIELD: two-phase list read (request/list-page.ts).
  describe('two-phase page read', () => {
    const route = (handlers: { count?: unknown; keys?: (sql: string) => unknown[]; rows?: unknown[] }) =>
      (dataCollector as jest.Mock).mockImplementation(async ({ query }: { query: string }) => {
        if (/AS total/.test(query)) return { data: [{ total: handlers.count ?? 0 }], err: null };
        if (/^SELECT TraceId, SpanId, toString\(Timestamp\)/.test(query.trim())) {
          return { data: handlers.keys ? handlers.keys(query) : [], err: null };
        }
        return { data: handlers.rows ?? [], err: null };
      });
    const key = (n: number) => ({
      TraceId: `t${n}`,
      SpanId: `s${n}`,
      ts: `2024-01-30 00:00:0${n}.000000000`,
      sec: 1706572800 + n,
    });

    it('reads the keys, then only those rows, in the key order, with the count', async () => {
      const keys = [key(3), key(2), key(1)];
      route({
        count: 42,
        keys: () => keys,
        rows: [
          { TraceId: 't1', SpanId: 's1', Timestamp: 'one' },
          { TraceId: 't3', SpanId: 's3', Timestamp: 'three' },
          { TraceId: 't2', SpanId: 's2', Timestamp: 'two' },
        ],
      });

      const result = await getRequests({ ...baseParams, limit: 3, offset: 0 });

      expect(result.total).toBe(42);
      expect((result.records as any[]).map((r) => r.SpanId)).toEqual(['s3', 's2', 's1']);
      const queries = (dataCollector as jest.Mock).mock.calls.map((c) => c[0].query as string);
      const rowsSql = queries.find((q) => q.trim().startsWith('SELECT * FROM'))!;
      expect(rowsSql).toContain("(TraceId, SpanId) IN (('t3', 's3'), ('t2', 's2'), ('t1', 's1'))");
      expect(rowsSql).toContain('Timestamp >= toDateTime(1706572801)');
      expect(rowsSql).toContain('Timestamp < toDateTime(1706572804)');
      // The full filter still applies to the rows read.
      expect(rowsSql).toContain('Timestamp >= parseDateTimeBestEffort(');
      // No query reads every column of the window any more.
      expect(queries.filter((q) => /SELECT \*/.test(q) && !/\(TraceId, SpanId\) IN/.test(q))).toEqual([]);
      expect(result.nextCursor).toEqual({ ts: keys[2].ts, spanId: 's1' });
    });

    it('widens newest-first slices only until the page is full', async () => {
      const seen: string[] = [];
      route({
        count: 10,
        keys: (sql) => {
          seen.push(sql);
          // The 1-day slice holds one row; the 3-day slice fills the page.
          return seen.length === 1 ? [key(1)] : [key(2), key(1)];
        },
        rows: [],
      });

      await getRequests({ ...baseParams, limit: 2, offset: 0 });

      expect(seen).toHaveLength(2);
      const end = Date.parse('2024-01-31') / 1000;
      expect(seen[0]).toContain(`Timestamp >= toDateTime(${end - 86400})`);
      expect(seen[1]).toContain(`Timestamp >= toDateTime(${end - 3 * 86400})`);
    });

    it('ends with the whole window, so a sparse filter still finds every row', async () => {
      const seen: string[] = [];
      route({ count: 1, keys: (sql) => (seen.push(sql), [key(1)]), rows: [] });

      await getRequests({ ...baseParams, limit: 25, offset: 0 });

      expect(seen).toHaveLength(4);
      expect(seen[3]).not.toMatch(/toDateTime\(\d+\)/);
      for (const sql of seen) {
        expect(sql).toContain('Timestamp >= parseDateTimeBestEffort(');
        expect(sql).toMatch(/LIMIT 25\s+OFFSET 0/);
      }
    });

    it('keeps OFFSET paging and the exact filter in every slice', async () => {
      const seen: string[] = [];
      route({ count: 100, keys: (sql) => (seen.push(sql), Array.from({ length: 25 }, (_, i) => key(i % 9))) });

      await getRequests({
        ...baseParams,
        limit: 25,
        offset: 50,
        selectedConfig: { environments: ['production'], services: ['api'] },
      } as any);

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/ORDER BY Timestamp DESC, SpanId DESC\s+LIMIT 25\s+OFFSET 50/);
      expect(seen[0]).toContain("SpanEnvironment IN ('production')");
      expect(seen[0]).toContain("ServiceName IN ('api')");
    });

    it('continues from a cursor instead of OFFSET for the newest-first order', async () => {
      const seen: string[] = [];
      route({ count: 100, keys: (sql) => (seen.push(sql), [key(1)]) });

      await getRequests({
        ...baseParams,
        limit: 25,
        offset: 50,
        cursor: { ts: '2024-01-20 10:00:00.123456789', spanId: 'abc123' },
      } as any);

      expect(seen[0]).toContain(
        "(Timestamp < '2024-01-20 10:00:00.123456789' OR (Timestamp = '2024-01-20 10:00:00.123456789' AND SpanId < 'abc123'))"
      );
      expect(seen[0]).toMatch(/OFFSET 0/);
      // Slices are measured back from the cursor, not the window end.
      const anchor = Date.parse('2024-01-20T10:00:00Z') / 1000 + 1;
      expect(seen[0]).toContain(`Timestamp >= toDateTime(${anchor - 86400})`);
    });

    it('ignores a cursor and reads the whole window for any other order', async () => {
      const seen: string[] = [];
      route({ count: 5, keys: (sql) => (seen.push(sql), []) });

      const result = await getRequests({
        ...baseParams,
        limit: 25,
        offset: 25,
        sorting: { type: 'Duration', direction: 'DESC' },
        cursor: { ts: '2024-01-20 10:00:00', spanId: 'abc' },
      } as any);

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatch(/ORDER BY Duration DESC\s+LIMIT 25\s+OFFSET 25/);
      expect(seen[0]).not.toContain('SpanId <');
      expect(seen[0]).not.toMatch(/toDateTime\(\d+\)/);
      expect(result.nextCursor).toBeNull();
    });

    it('returns the read error rather than a partial page', async () => {
      (dataCollector as jest.Mock).mockImplementation(async ({ query }: { query: string }) =>
        /AS total/.test(query)
          ? { data: [{ total: 1 }], err: null }
          : { data: null, err: 'This range is too large to load. Try a shorter range.' }
      );
      const result = await getRequests(baseParams);
      expect(result.err).toBe('This range is too large to load. Try a shorter range.');
      expect(result.records).toBeUndefined();
    });
  });

  it('returns err when count query fails', async () => {
    (dataCollector as jest.Mock).mockResolvedValueOnce({ data: null, err: 'DB error' });
    const result = await getRequests(baseParams);
    expect(result.err).toBe('DB error');
  });

  it('applies sorting when provided', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 5 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      sorting: { type: 'Timestamp', direction: 'ASC' },
    });
    const { query } = (dataCollector as jest.Mock).mock.calls[1][0];
    expect(query).toContain('ORDER BY Timestamp ASC');
  });

  it('applies toFloat64OrZero ORDER BY for cost sorting', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 5 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      sorting: { type: 'gen_ai.usage.cost', direction: 'DESC' },
    });
    const { query } = (dataCollector as jest.Mock).mock.calls[1][0];
    expect(query).toContain('toFloat64OrZero(gen_ai.usage.cost)');
  });

  it('applies toInt32OrZero ORDER BY for tokens sorting', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 5 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      sorting: { type: 'gen_ai.usage.prompt_tokens', direction: 'ASC' },
    });
    const { query } = (dataCollector as jest.Mock).mock.calls[1][0];
    expect(query).toContain('toInt32OrZero(gen_ai.usage.prompt_tokens)');
  });

  it('does not interpolate injected ORDER BY type or direction', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 5 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null })
      .mockResolvedValueOnce({ data: [{ total: 5 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      sorting: { type: 'Timestamp; DROP TABLE', direction: 'ASC' },
    });
    const typeQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(typeQuery).toContain('ORDER BY Timestamp DESC');
    expect(typeQuery).not.toContain('DROP TABLE');

    await getRequests({
      ...baseParams,
      sorting: { type: 'Timestamp', direction: 'ASC; SELECT 1' },
    });
    const directionQuery = (dataCollector as jest.Mock).mock.calls[3][0].query as string;
    expect(directionQuery).toContain('ORDER BY Timestamp DESC');
    expect(directionQuery).not.toContain('SELECT 1');
  });

  it('lists one matching span per trace when generation-health chips are on', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 3 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      selectedConfig: { generationHealth: ['truncated'] },
    } as typeof baseParams & { selectedConfig: { generationHealth: string[] } });

    const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(countQuery).toContain('uniqExact(TraceId)');
    expect(countQuery).not.toContain('COUNT(*)');
    expect(listQuery).toContain('LIMIT 1 BY TraceId');
  });

  it('lists one matching span per trace when the agent-loop chip is on', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 2 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests({
      ...baseParams,
      selectedConfig: { agentLoop: true },
    } as typeof baseParams & { selectedConfig: { agentLoop: boolean } });

    const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(countQuery).toContain('uniqExact(TraceId)');
    expect(listQuery).toContain('LIMIT 1 BY TraceId');
  });

  it('keeps span-level counts when generation-health chips are off', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 3 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getRequests(baseParams);

    const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(countQuery).toContain('COUNT(*)');
    expect(listQuery).not.toContain('LIMIT 1 BY TraceId');
  });
});

describe('getTraceSummaries', () => {
  // SHIELD: a read the browser has abandoned is cancelled on ClickHouse too.
  it('hands the request signal to the count and the page reads', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 1 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });
    const signal = new AbortController().signal;

    await getTraceSummaries({ ...baseParams, limit: 10, offset: 0, signal });

    const calls = (dataCollector as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].abort_signal).toBe(signal);
    expect(calls[1][0].abort_signal).toBe(signal);
  });

  it('sends no abort signal when the request has none', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 1 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getTraceSummaries({ ...baseParams, limit: 10, offset: 0 });

    const calls = (dataCollector as jest.Mock).mock.calls;
    expect(calls[0][0]).not.toHaveProperty('abort_signal');
    expect(calls[1][0]).not.toHaveProperty('abort_signal');
  });

  it('counts unique traces and returns one root-oriented row per trace', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 3 }], err: null })
      .mockResolvedValueOnce({
        data: [{ TraceId: 'trace-1', SpanId: 'root-1', SpanCount: 4 }],
        err: null,
      });

    const result = await getTraceSummaries({ ...baseParams, limit: 10, offset: 0 });

    expect(result.total).toBe(3);
    expect(result.records).toEqual([
      { TraceId: 'trace-1', SpanId: 'root-1', SpanCount: 4 },
    ]);
    const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query;
    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(countQuery).toContain('uniqExact(TraceId)');
    expect(listQuery).toContain('WITH page AS');
    expect(listQuery).toContain('INNER JOIN page AS p ON t.TraceId = p.TraceId');
    expect(listQuery).toContain("t.ParentSpanId = '0000000000000000'");
    expect(listQuery).toContain('t.SpanId');
    expect(listQuery).toContain('t.Timestamp >= parseDateTimeBestEffort');
    expect(listQuery).toContain('LIMIT 10');
    expect(listQuery).toContain('OFFSET 0');
    expect(listQuery.match(/LIMIT/g)).toHaveLength(1);
    expect(listQuery).not.toContain('argMin(Events');
    expect(listQuery).not.toContain('argMin(Links');
    expect(listQuery).toContain('AS SpanCount');
    expect(listQuery).toContain('AS ErrorCount');
    expect(listQuery).toContain('ORDER BY p.TraceStart DESC');
  });

  it('lists a trace whose every span failed', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 1 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getTraceSummaries({ ...baseParams, limit: 10, offset: 0 });

    const allStatuses =
      "StatusCode IN ('STATUS_CODE_OK', 'STATUS_CODE_UNSET', 'Ok', 'Unset', 'STATUS_CODE_ERROR', 'Error', 'ERROR')";
    const countQuery = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(countQuery).toContain(allStatuses);
    expect(listQuery).toContain(allStatuses);
  });

  it('honors an ascending timestamp sort on the paged trace ids', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 1 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getTraceSummaries({
      ...baseParams,
      limit: 10,
      offset: 0,
      sorting: { type: 'Timestamp', direction: 'asc' },
    });

    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(listQuery).toContain('ORDER BY TraceStart ASC');
    expect(listQuery).toContain('ORDER BY p.TraceStart ASC');
  });

  it('quotes the time bounds and clamps the page size', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 0 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getTraceSummaries({
      timeLimit: {
        start: "2024-01-01' OR 1=1 --",
        end: '2024-01-31',
        type: '1M',
      },
      limit: '10; DROP TABLE otel_traces',
      offset: -5,
    } as any);

    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(listQuery).toContain("parseDateTimeBestEffort('2024-01-01\\' OR 1=1 --')");
    expect(listQuery).not.toContain("'2024-01-01' OR 1=1");
    expect(listQuery).not.toContain('DROP TABLE');
    expect(listQuery).toContain('LIMIT 10');
    expect(listQuery).toContain('OFFSET 0');
  });

  it('ignores an unknown sort and pages newest first', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ total: 0 }], err: null })
      .mockResolvedValueOnce({ data: [], err: null });

    await getTraceSummaries({
      ...baseParams,
      sorting: { type: 'Timestamp', direction: 'asc; DROP TABLE x' },
    } as any);

    const listQuery = (dataCollector as jest.Mock).mock.calls[1][0].query as string;
    expect(listQuery).toContain('ORDER BY p.TraceStart DESC');
    expect(listQuery).not.toContain('DROP TABLE');
  });

  it('returns the count error without running the list query', async () => {
    (dataCollector as jest.Mock).mockResolvedValueOnce({
      data: null,
      err: 'count failed',
    });

    const result = await getTraceSummaries(baseParams);

    expect(result.err).toBe('count failed');
    expect(dataCollector).toHaveBeenCalledTimes(1);
  });
});

it('counts unique trace IDs in the ClickHouse trace volume series', async () => {
  (dataCollector as jest.Mock).mockResolvedValueOnce({ data: [{ label: '2024/01', count: 2 }], err: null });

  const result = await getTraceSummarySeries(baseParams);

  expect(result.total).toBe(2);
  const query = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
  expect(query).toContain('GROUP BY TraceId');
  expect(query).toContain('FROM');
});

it('buckets each trace once, by the time it starts', async () => {
  (dataCollector as jest.Mock).mockResolvedValueOnce({ data: [], err: null });

  await getTraceSummarySeries(baseParams);

  const query = (dataCollector as jest.Mock).mock.calls[0][0].query as string;
  // A trace crossing a bucket boundary must not land in both buckets.
  expect(query).toContain('min(Timestamp) AS TraceStart');
  expect(query).toMatch(/DATE_TRUNC\('\w+', TraceStart, 'UTC'\)/);
  expect(query).not.toMatch(/DATE_TRUNC\('\w+', Timestamp/);
  expect(query).toContain('CAST(count() AS INTEGER) AS count');
});

describe('getRequestViaSpanId', () => {
  it('queries by SpanId and returns record', async () => {
    (dataCollector as jest.Mock).mockResolvedValue({
      data: [{ SpanId: 'span-1', SpanName: 'test' }],
      err: null,
    });
    const result = await getRequestViaSpanId('span-1');
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain("SpanId='span-1'");
    expect(result.record).toEqual({ SpanId: 'span-1', SpanName: 'test' });
  });
});

describe('getRequestViaTraceId', () => {
  it('queries by TraceId and returns record', async () => {
    (dataCollector as jest.Mock).mockResolvedValue({
      data: [{ TraceId: 'trace-1' }],
      err: null,
    });
    const result = await getRequestViaTraceId('trace-1');
    expect(result.record).toEqual({ TraceId: 'trace-1' });
  });
});

describe('getHeirarchyViaSpanId', () => {
  it('returns error when span not found (traceId query returns empty)', async () => {
    (dataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
    const result = await getHeirarchyViaSpanId('span-1');
    expect(result.err).toBe('Span not found');
  });

  it('fetches all spans by traceId and builds hierarchy', async () => {
    const rootSpan = { SpanId: 'root-span', ParentSpanId: '', TraceId: 't1' };
    const childSpan = { SpanId: 'child-span', ParentSpanId: 'root-span', TraceId: 't1' };

    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ TraceId: 't1' }], err: null })   // step 1: get traceId
      .mockResolvedValueOnce({ data: [rootSpan, childSpan], err: null }); // step 2: get all spans

    const result = await getHeirarchyViaSpanId('child-span');
    expect(dataCollector).toHaveBeenCalledTimes(2);
    expect(result.err).toBeNull();
    expect(result.record).toBeDefined();
  });

  it('returns error when all-spans query fails', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ TraceId: 't1' }], err: null })
      .mockResolvedValueOnce({ data: [], err: 'DB error' });

    const result = await getHeirarchyViaSpanId('child-span');
    expect(dataCollector).toHaveBeenCalledTimes(2);
    expect(result.err).toBeTruthy();
  });

  it('returns error when trace id is missing from the span row', async () => {
    (dataCollector as jest.Mock).mockResolvedValueOnce({ data: [{}], err: null });

    const result = await getHeirarchyViaSpanId('span-1');

    expect(result).toEqual({ err: 'TraceId not found for span', record: {} });
  });

  it('returns error when hierarchy cannot be built', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ TraceId: 't1' }], err: null })
      .mockResolvedValueOnce({
        data: [{ SpanId: 'orphan', ParentSpanId: 'missing-parent', TraceId: 't1' }],
        err: null,
      });

    const result = await getHeirarchyViaSpanId('orphan');

    expect(result.err).toBeNull();
    expect(result.record).toMatchObject({
      SpanId: 'orphan',
      ParentSpanId: 'missing-parent',
      TraceId: 't1',
      children: [],
    });
  });

  it('unions spans across subagent sessions when source span is a subagent', async () => {
    // Source span belongs to subagent 'sub-1' whose parent chat is 'parent-1'.
    // Expectation: step 2 query unions trace + parent's session_id + any
    // subagent whose parent_id is 'parent-1' (resource OR span attr).
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({
        data: [{ TraceId: 't1', CodingSessionId: 'sub-1', CodingParentId: 'parent-1' }],
        err: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            SpanId: 'root',
            ParentSpanId: '',
            SpanName: 'coding_agent.session',
            SpanAttributes: { 'coding_agent.session.id': 'parent-1' },
            Timestamp: 1,
          },
          {
            SpanId: 'sub-tool',
            ParentSpanId: '',
            SpanName: 'coding_agent.tool.call',
            SpanAttributes: { 'coding_agent.session.id': 'sub-1' },
            Timestamp: 2,
          },
        ],
        err: null,
      });

    const result = await getHeirarchyViaSpanId('any-span-in-sub-1');
    expect(dataCollector).toHaveBeenCalledTimes(2);
    const [, secondCall] = (dataCollector as jest.Mock).mock.calls;
    const allSpansQuery = secondCall[0].query as string;
    expect(allSpansQuery).toContain("SpanAttributes['coding_agent.session.id'] = 'parent-1'");
    expect(allSpansQuery).toContain("ResourceAttributes['coding_agent.agent.parent_id'] = 'parent-1'");
    // Coding sessions take the newest window (DESC) and UNION prompt/response
    // turns so Chat view cannot lose user inputs outside a 5k ASC slice.
    expect(allSpansQuery).toContain('ORDER BY Timestamp DESC');
    expect(allSpansQuery).toContain("gen_ai.input.messages");
    expect(allSpansQuery).toContain('UNION DISTINCT');
    expect(result.err).toBeNull();
  });

  it('uses own session_id when no parent_id is set', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({
        data: [{ TraceId: 't1', CodingSessionId: 'top-chat', CodingParentId: '' }],
        err: null,
      })
      .mockResolvedValueOnce({
        data: [
          {
            SpanId: 'root',
            ParentSpanId: '',
            SpanName: 'coding_agent.session',
            SpanAttributes: { 'coding_agent.session.id': 'top-chat' },
            Timestamp: 1,
          },
        ],
        err: null,
      });

    await getHeirarchyViaSpanId('any-span-in-top-chat');
    const [, secondCall] = (dataCollector as jest.Mock).mock.calls;
    const allSpansQuery = secondCall[0].query as string;
    expect(allSpansQuery).toContain("SpanAttributes['coding_agent.session.id'] = 'top-chat'");
  });
});

describe('getRequestExist', () => {
  it('calls dataCollector with total count query', async () => {
    await getRequestExist();
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('total_requests');
    expect(query).toContain('otel_traces');
  });
});

describe('getAttributeKeys', () => {
  it('reads the keys table when it has rows', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [{ key: 'gen_ai.system' }, { key: 'gen_ai.request.model' }], err: null })
      .mockResolvedValueOnce({ data: [{ key: 'service.name' }], err: null });

    const result = await getAttributeKeys(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(2);
    const [call1, call2] = (dataCollector as jest.Mock).mock.calls;
    expect(call1[0].query).toContain('shield360_attribute_keys');
    expect(call1[0].query).toContain("scope = 'span'");
    expect(call2[0].query).toContain("scope = 'resource'");
    expect(result.spanAttributeKeys).toEqual(['gen_ai.system', 'gen_ai.request.model']);
    expect(result.resourceAttributeKeys).toEqual(['service.name']);
    expect(result.err).toBeNull();
  });

  it('scans otel_traces when the keys table is empty', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: [], err: null })
      .mockResolvedValueOnce({ data: [], err: null })
      .mockResolvedValueOnce({ data: [{ key: 'gen_ai.system' }], err: null })
      .mockResolvedValueOnce({ data: [{ key: 'service.name' }], err: null });

    const result = await getAttributeKeys(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(4);
    const [, , call3, call4] = (dataCollector as jest.Mock).mock.calls;
    expect(call3[0].query).toContain('arrayJoin(mapKeys(SpanAttributes))');
    expect(call4[0].query).toContain('arrayJoin(mapKeys(ResourceAttributes))');
    expect(result.spanAttributeKeys).toEqual(['gen_ai.system']);
    expect(result.resourceAttributeKeys).toEqual(['service.name']);
    expect(result.err).toBeNull();
  });

  it('returns empty arrays when the scan has no data', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: null, err: null })
      .mockResolvedValueOnce({ data: null, err: null })
      .mockResolvedValueOnce({ data: null, err: null })
      .mockResolvedValueOnce({ data: null, err: null });

    const result = await getAttributeKeys(baseParams);
    expect(result.spanAttributeKeys).toEqual([]);
    expect(result.resourceAttributeKeys).toEqual([]);
  });

  it('falls back to the scan when the keys table cannot be read, and propagates its error', async () => {
    (dataCollector as jest.Mock)
      .mockResolvedValueOnce({ data: null, err: 'no such table' })
      .mockResolvedValueOnce({ data: [], err: null })
      .mockResolvedValueOnce({ data: null, err: 'span error' })
      .mockResolvedValueOnce({ data: [], err: null });

    const result = await getAttributeKeys(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(4);
    expect(result.err).toBe('span error');
  });
});

describe('getGroupedRequests', () => {
  it('returns predefined and attribute group expressions', () => {
    expect(getGroupByExpression('model')).toBe("SpanAttributes['gen_ai.request.model']");
    expect(getGroupByExpression('provider')).toBe("SpanAttributes['gen_ai.provider.name']");
    expect(getGroupByExpression('applicationName')).toBe("ResourceAttributes['service.name']");
    expect(getGroupByExpression('custom.attribute')).toBe("SpanAttributes['custom.attribute']");
    expect(getGroupByExpression('ResourceAttributes:service.namespace')).toBe(
      "ResourceAttributes['service.namespace']"
    );
    expect(getGroupByExpression('')).toBeNull();
    expect(getGroupByExpression('Field:NotAllowed')).toBeNull();
  });

  it('returns an error and skips querying for an invalid Field groupBy', async () => {
    const result = await getGroupedRequests(baseParams as any, 'Field:!!!');

    expect(result.err).toBe('Invalid groupBy value');
    expect(result.data).toEqual([]);
    expect(dataCollector).not.toHaveBeenCalled();
  });

  it('builds a grouped query for an allowed Field groupBy', async () => {
    (dataCollector as jest.Mock).mockResolvedValue({ data: [{ group_value: 'ok' }], err: null });

    await getGroupedRequests(baseParams as any, 'Field:SpanName');

    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('SpanName AS group_value');
  });

  it('escapes backslashes before quotes in attribute groupBy values', async () => {
    (dataCollector as jest.Mock).mockResolvedValue({ data: [{ group_value: 'ok' }], err: null });

    await getGroupedRequests(baseParams as any, "SpanAttributes:gen\\ai.system's");

    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain("SpanAttributes['gen\\\\ai.system\\'s'] AS group_value");
  });
});
