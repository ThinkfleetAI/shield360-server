// What GitHub reports about GitHub Copilot, per tenant, from the GitHub
// Copilot connector: daily usage per user (and its breakdown by editor,
// feature, language and model), the organisation's daily totals, seat
// activity, and Copilot audit-log events. Counts and identifiers only: none
// of these tables holds a prompt, a completion or code.

/** One row per user per day, from the users-1-day usage report. */
export const COPILOT_USER_DAILY_TABLE = "shield360_copilot_user_daily";
/** A user's day split by editor, feature, language and model. */
export const COPILOT_USAGE_BREAKDOWN_TABLE = "shield360_copilot_usage_breakdown";
/** The organisation's (or enterprise's) daily totals. */
export const COPILOT_ORG_DAILY_TABLE = "shield360_copilot_org_daily";
/** Each seat's last activity, editor and authentication, as GitHub lists it. */
export const COPILOT_SEAT_ACTIVITY_TABLE = "shield360_copilot_seat_activity";
/** Copilot events from the GitHub audit log (policy, seats, content exclusions). */
export const COPILOT_AUDIT_EVENTS_TABLE = "shield360_copilot_audit_events";

export const COPILOT_TABLES = [
	COPILOT_USER_DAILY_TABLE,
	COPILOT_USAGE_BREAKDOWN_TABLE,
	COPILOT_ORG_DAILY_TABLE,
	COPILOT_SEAT_ACTIVITY_TABLE,
	COPILOT_AUDIT_EVENTS_TABLE,
] as const;
