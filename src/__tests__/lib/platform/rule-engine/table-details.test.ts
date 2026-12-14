import {
  SHIELD360_RULES_TABLE_NAME,
  SHIELD360_RULE_CONDITION_GROUPS_TABLE_NAME,
  SHIELD360_RULE_CONDITIONS_TABLE_NAME,
  SHIELD360_RULE_ENTITIES_TABLE_NAME,
} from '@/lib/platform/rule-engine/table-details';

describe('rule-engine table-details', () => {
  it('SHIELD360_RULES_TABLE_NAME is correct', () => {
    expect(SHIELD360_RULES_TABLE_NAME).toBe('shield360_rules');
  });

  it('SHIELD360_RULE_CONDITION_GROUPS_TABLE_NAME is correct', () => {
    expect(SHIELD360_RULE_CONDITION_GROUPS_TABLE_NAME).toBe('shield360_rule_condition_groups');
  });

  it('SHIELD360_RULE_CONDITIONS_TABLE_NAME is correct', () => {
    expect(SHIELD360_RULE_CONDITIONS_TABLE_NAME).toBe('shield360_rule_conditions');
  });

  it('SHIELD360_RULE_ENTITIES_TABLE_NAME is correct', () => {
    expect(SHIELD360_RULE_ENTITIES_TABLE_NAME).toBe('shield360_rule_entities');
  });

  it('all table names are non-empty strings', () => {
    const names = [
      SHIELD360_RULES_TABLE_NAME,
      SHIELD360_RULE_CONDITION_GROUPS_TABLE_NAME,
      SHIELD360_RULE_CONDITIONS_TABLE_NAME,
      SHIELD360_RULE_ENTITIES_TABLE_NAME,
    ];
    names.forEach((n) => {
      expect(typeof n).toBe('string');
      expect(n.length).toBeGreaterThan(0);
    });
  });

  it('all table names are unique', () => {
    const names = [
      SHIELD360_RULES_TABLE_NAME,
      SHIELD360_RULE_CONDITION_GROUPS_TABLE_NAME,
      SHIELD360_RULE_CONDITIONS_TABLE_NAME,
      SHIELD360_RULE_ENTITIES_TABLE_NAME,
    ];
    expect(new Set(names).size).toBe(names.length);
  });
});
