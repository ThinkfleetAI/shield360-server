jest.mock('@/lib/platform/common', () => {
  const collector = jest.fn();
  return { dataCollector: collector, intelligenceDataCollector: collector };
});
const mockMayStoreContent = jest.fn(async () => false);
jest.mock('@/lib/platform/retention/content-policy', () => ({
  mayStoreContent: (...args: unknown[]) => mockMayStoreContent(...(args as [])),
}));

import { addMessage, updateMessage, createConversation } from '@/lib/platform/chat/conversation';
import { dataCollector } from '@/lib/platform/common';
import { CONTENT_WITHHELD } from '@/lib/platform/retention/content-fields';

const KEY = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123';
const ROWS = [{ TraceId: 't1', Body: 'customer wrote: my card is 4111 1111 1111 1111', duration_ms: 12 }];

beforeEach(() => {
  jest.clearAllMocks();
  mockMayStoreContent.mockResolvedValue(false);
  (dataCollector as jest.Mock).mockResolvedValue({ data: {}, err: null });
});

describe('chat history when content may not be stored', () => {
  it('keeps the text people typed and Rex wrote, without secrets, and withholds trace content in results', async () => {
    const content = `Use ${KEY}\n\`\`\`query-result\n${JSON.stringify(ROWS)}\n\`\`\``;
    await addMessage({ conversationId: 'c1', role: 'assistant', content, queryResult: JSON.stringify(ROWS) }, 'cfg-1');
    expect(mockMayStoreContent).toHaveBeenCalledWith('cfg-1');
    const values = (dataCollector as jest.Mock).mock.calls[0][0].values[0];
    expect(values.content).toContain('Use ');
    expect(values.content).not.toContain(KEY);
    expect(values.content).not.toContain('4111');
    expect(values.content).toContain(CONTENT_WITHHELD);
    const stored = JSON.parse(values.query_result);
    expect(stored.contentWithheld).toBe(true);
    expect(stored.rows).toEqual([{ TraceId: 't1', Body: CONTENT_WITHHELD, duration_ms: 12 }]);
  });

  it('holds a result over a content table to the allowlist, aliases included', async () => {
    const rows = [{ TraceId: 't1', b: 'my card is 4111 1111 1111 1111', model: 'gpt-4o' }];
    await updateMessage('m1', { queryResult: JSON.stringify(rows), sql: 'SELECT TraceId, Body AS b, model FROM otel_logs' });
    const [{ query }] = (dataCollector as jest.Mock).mock.calls[0];
    expect(query).not.toContain('4111');
    expect(query).toContain('gpt-4o');
    expect(query).not.toContain('SELECT');
  });

  it('withholds content from a result saved after the person runs the SQL', async () => {
    await updateMessage('m1', { queryResult: JSON.stringify(ROWS), queryRowsRead: 1 });
    const [{ query }] = (dataCollector as jest.Mock).mock.calls[0];
    expect(query).not.toContain('4111');
    expect(query).toContain('contentWithheld');
    expect(query).toContain(CONTENT_WITHHELD);
  });

  it('scrubs secrets from conversation titles', async () => {
    await createConversation(`About ${KEY}`, 'openai', 'gpt-4o');
    const values = (dataCollector as jest.Mock).mock.calls[0][0].values[0];
    expect(values.title).not.toContain(KEY);
  });
});

describe('chat history when content may be stored', () => {
  it('keeps result content, still bounded and without secrets', async () => {
    mockMayStoreContent.mockResolvedValue(true);
    await addMessage({ conversationId: 'c1', role: 'assistant', content: `ok ${KEY}`, queryResult: JSON.stringify(ROWS) });
    const values = (dataCollector as jest.Mock).mock.calls[0][0].values[0];
    expect(values.content).not.toContain(KEY);
    const stored = JSON.parse(values.query_result);
    expect(stored.contentWithheld).toBe(false);
    expect(stored.rows[0].Body).toContain('4111');
  });
});
