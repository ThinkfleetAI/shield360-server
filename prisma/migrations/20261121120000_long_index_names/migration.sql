-- SHIELD: three indexes were created with names longer than PostgreSQL's 63
-- character limit, so PostgreSQL cut them short ("..._created_at_"), while
-- schema.prisma expects Prisma's own shortened names ("..._created_idx"). Same
-- columns, same index: only the name differs, and `prisma migrate diff` kept
-- reporting it as drift. Renaming an index changes no data and is instant.
-- Each rename runs only when the old name is there and the new one is not, so
-- a database renamed by hand is left as it is.

DO $$
DECLARE
    pair TEXT[];
BEGIN
    FOREACH pair SLICE 1 IN ARRAY ARRAY[
        ['agent_mandate_payment_database_config_id_mandate_id_created_at_', 'agent_mandate_payment_database_config_id_mandate_id_created_idx'],
        ['inbound_agent_decision_database_config_id_agent_id_checked_at_i', 'inbound_agent_decision_database_config_id_agent_id_checked__idx'],
        ['inbound_agent_decision_database_config_id_operator_id_checked_a', 'inbound_agent_decision_database_config_id_operator_id_check_idx']
    ]
    LOOP
        IF to_regclass(quote_ident(pair[1])) IS NOT NULL AND to_regclass(quote_ident(pair[2])) IS NULL THEN
            EXECUTE format('ALTER INDEX %I RENAME TO %I', pair[1], pair[2]);
        END IF;
    END LOOP;
END $$;
