import {
  SHIELD360_PROVIDERS_TABLE_NAME,
  SHIELD360_PROVIDER_MODELS_TABLE_NAME,
} from '@/lib/platform/providers/table-details';

describe('providers table-details', () => {
  it('exports the correct providers table name', () => {
    expect(SHIELD360_PROVIDERS_TABLE_NAME).toBe('shield360_providers');
  });

  it('exports the correct provider models table name', () => {
    expect(SHIELD360_PROVIDER_MODELS_TABLE_NAME).toBe('shield360_provider_models');
  });
});
