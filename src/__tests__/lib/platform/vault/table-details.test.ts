import { SHIELD360_VAULT_TABLE_NAME } from '@/lib/platform/vault/table-details';

describe('vault table-details', () => {
  it('exports the correct vault table name', () => {
    expect(SHIELD360_VAULT_TABLE_NAME).toBe('shield360_vault');
  });
});
