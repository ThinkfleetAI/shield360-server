jest.mock('@/lib/platform/common', () => ({
  dataCollector: jest.fn().mockResolvedValue({ data: [] }),
  OTEL_TRACES_TABLE_NAME: 'otel_traces',
}));
// Isolate the built-in ClickHouse SQL path: the external-source router pulls in
// the telemetry-source/next-auth chain (ESM `jose`) which Jest cannot parse.
// Returning null routes every helper to the built-in SQL branch under test.
jest.mock('@/lib/platform/llm/external', () => ({
  externalTotalCost: jest.fn().mockResolvedValue(null),
  externalAverageCost: jest.fn().mockResolvedValue(null),
  externalCostPerTime: jest.fn().mockResolvedValue(null),
  externalAverageTokens: jest.fn().mockResolvedValue(null),
  externalTokensPerTime: jest.fn().mockResolvedValue(null),
  externalGenerationByCategories: jest.fn().mockResolvedValue(null),
  externalGenerationByProvider: jest.fn().mockResolvedValue(null),
  externalTopModels: jest.fn().mockResolvedValue(null),
  externalCostByApplication: jest.fn().mockResolvedValue(null),
  externalCostByEnvironment: jest.fn().mockResolvedValue(null),
  externalModelsPerTime: jest.fn().mockResolvedValue(null),
}));

import { getTopModels, getModelsPerTime } from '@/lib/platform/llm/model';
import { dataCollector } from '@/lib/platform/common';

const baseParams = {
  timeLimit: {
    start: new Date('2024-01-01'),
    end: new Date('2024-01-31'),
    type: '1M',
  },
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe('getTopModels', () => {
  it('calls dataCollector with LIMIT and GROUP BY model', async () => {
    await getTopModels({ ...baseParams, top: 5 });
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('model_count');
    expect(query).toContain('GROUP BY');
    expect(query).toContain('LIMIT 5');
  });

  it('respects top parameter', async () => {
    await getTopModels({ ...baseParams, top: 10 });
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('LIMIT 10');
  });
});

describe('getModelsPerTime', () => {
  it('calls dataCollector with time-series model query', async () => {
    await getModelsPerTime(baseParams);
    expect(dataCollector).toHaveBeenCalledTimes(1);
    const { query } = (dataCollector as jest.Mock).mock.calls[0][0];
    expect(query).toContain('models');
    expect(query).toContain('model_counts');
    expect(query).toContain('request_time');
    expect(query).toContain('GROUP BY');
  });

  // SHIELD: days in the reader's zone, and only a known one.
  it('buckets and labels days in the reader zone, UTC otherwise', async () => {
    await getModelsPerTime({ ...baseParams, timezone: 'Asia/Tokyo' } as any);
    expect((dataCollector as jest.Mock).mock.calls.at(-1)[0].query).toMatch(/Timestamp, 'Asia\/Tokyo'\), '%Y\/%m\/%d', 'Asia\/Tokyo'\) AS request_time/);
    await getModelsPerTime(baseParams as any);
    expect((dataCollector as jest.Mock).mock.calls.at(-1)[0].query).toMatch(/Timestamp, 'UTC'\), '%Y\/%m\/%d', 'UTC'\) AS request_time/);
  });
});

// SHIELD: `top` comes straight from the request body.
describe('getTopModels LIMIT', () => {
  it.each([
    ['3; DROP TABLE otel_traces', 3],
    ['1 UNION ALL SELECT name FROM system.tables', 3],
    [-4, 3],
    ['not a number', 3],
    [50, 50],
  ])('writes %j as LIMIT %d', async (top, expected) => {
    await getTopModels({ ...baseParams, top } as any);
    const query: string = (dataCollector as jest.Mock).mock.calls.at(-1)[0].query;
    expect(query).toMatch(new RegExp(`LIMIT ${expected};`));
    expect(query).not.toContain('DROP');
    expect(query).not.toContain('UNION');
  });
});
