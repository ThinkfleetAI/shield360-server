// How long derived stores keep their rows, in days. One place, so the
// ClickHouse TTL migration, the Postgres pruning job and the documentation
// (docs/latest/shield360/organisation/derived-data-retention.mdx) agree.
//
// Content already stored ages out under these periods; nothing is purged
// early. Copies under legal hold live in their own table, which has no TTL.

/** Rex chat messages (by creation) and conversations (by last activity). */
export const CHAT_RETENTION_DAYS = 90;
/** Saved trace analyses: model-written summaries of trace content. */
export const TRACE_ANALYSIS_RETENTION_DAYS = 30;
/** Openground runs: a person's own playground prompts and the responses. */
export const OPENGROUND_RETENTION_DAYS = 90;
/** Agent test transcripts (Postgres). The run's outcome and scores are kept. */
export const AGENT_TEST_TRANSCRIPT_RETENTION_DAYS = 90;

/**
 * SHIELD: interaction records — one row per prompt a person submitted to an
 * AI site. The record (who, when, which site, decision, kinds of data) is kept
 * for a year like other per-person activity; prompt and response text, kept
 * only where the organisation stores content, ages out sooner, like chat.
 * Copies under legal hold are not affected.
 */
export const AI_INTERACTION_RETENTION_DAYS = 365;
export const AI_INTERACTION_CONTENT_RETENTION_DAYS = 90;

/**
 * SHIELD: agent data gateway — access records (DataAccessRecord, Postgres):
 * who read which fields of which table, for what purpose, and how many rows;
 * never a value. Kept for a year, like other per-person activity, so a full
 * annual audit period of governed reads can be shown as evidence; then
 * deleted by the daily retention job, except records a legal hold covers.
 */
export const DATA_ACCESS_RECORD_RETENTION_DAYS = 365;
