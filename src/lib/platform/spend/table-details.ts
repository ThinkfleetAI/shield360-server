// What AI vendors say was billed, per tenant: daily amounts by product,
// project and model, and the seats each vendor has assigned.
/**
 * SHIELD: v2 keys rows by `key_id` as well. The first table did not, so costs
 * one vendor line split between several keys collapsed into one row and the
 * rest of the money was lost. See create-vendor-costs-v2-migration.
 */
export const VENDOR_COSTS_TABLE = "shield360_vendor_costs_v2";
/** The first costs table, kept until every tenant has re-imported into v2. */
export const LEGACY_VENDOR_COSTS_TABLE = "shield360_vendor_costs";
export const VENDOR_SEATS_TABLE = "shield360_vendor_seats";
/** API keys as each vendor lists them, for attributing spend to who uses them. */
export const VENDOR_KEYS_TABLE = "shield360_vendor_keys";
