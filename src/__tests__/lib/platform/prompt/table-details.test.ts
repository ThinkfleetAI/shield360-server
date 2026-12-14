import {
  SHIELD360_PROMPTS_TABLE_NAME,
  SHIELD360_PROMPT_VERSIONS_TABLE_NAME,
  SHIELD360_PROMPT_VERSION_DOWNLOADS_TABLE_NAME,
} from '@/lib/platform/prompt/table-details';

describe('prompt table-details', () => {
  it('exports the correct prompts table name', () => {
    expect(SHIELD360_PROMPTS_TABLE_NAME).toBe('shield360_prompts');
  });

  it('exports the correct prompt versions table name', () => {
    expect(SHIELD360_PROMPT_VERSIONS_TABLE_NAME).toBe('shield360_prompt_versions');
  });

  it('exports the correct prompt version downloads table name', () => {
    expect(SHIELD360_PROMPT_VERSION_DOWNLOADS_TABLE_NAME).toBe('shield360_prompt_version_downloads');
  });
});
