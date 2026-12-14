import { SHIELD360_CONTEXTS_TABLE_NAME } from '@/lib/platform/context/table-details';

describe('context table-details', () => {
  it('SHIELD360_CONTEXTS_TABLE_NAME is a non-empty string', () => {
    expect(typeof SHIELD360_CONTEXTS_TABLE_NAME).toBe('string');
    expect(SHIELD360_CONTEXTS_TABLE_NAME.length).toBeGreaterThan(0);
  });

  it('SHIELD360_CONTEXTS_TABLE_NAME has the correct value', () => {
    expect(SHIELD360_CONTEXTS_TABLE_NAME).toBe('shield360_contexts');
  });
});
