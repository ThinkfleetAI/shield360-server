// SHIELD: Microsoft 365 Copilot — the facts the connector is built on.
//
// Every endpoint, permission and identifier here is taken from Microsoft's
// own documentation (learn.microsoft.com); the setup guide
// (docs/latest/shield360/connectors/m365-copilot.mdx) lists the pages. Client
// safe: the screens read the app names and the list price too.

/** ClickHouse tables, per tenant (clickhouse/migrations/create-m365-copilot-tables-migration.ts). */
export const M365_COPILOT_ACTIVITY_TABLE = "shield360_m365_copilot_activity";
export const M365_COPILOT_INTERACTIONS_TABLE = "shield360_m365_copilot_interactions";

/** The connector type, in the spend family. */
export const M365_COPILOT_TYPE = "m365_copilot";

/** The product name seats and costs are written under. */
export const M365_COPILOT_PRODUCT = "Microsoft 365 Copilot";

/**
 * Microsoft's list price per user per month, in USD, used when the connector
 * names no price of its own. A list price, labelled as one: the invoice is the
 * authority, and enterprise agreements differ.
 */
export const M365_COPILOT_LIST_PRICE = 30;

/**
 * Copilot licence SKUs, from "Product names and service plan identifiers for
 * licensing" (Entra ID). Matched by skuId first and part number second, so a
 * SKU Microsoft renames is still found.
 */
export const COPILOT_SKUS: readonly { skuId: string; partNumber: string; name: string }[] = [
	{ skuId: "639dec6b-bb19-468b-871c-c5c441c4b0cb", partNumber: "Microsoft_365_Copilot", name: "Microsoft 365 Copilot" },
	{ skuId: "a809996b-059e-42e2-9866-db24b99a9782", partNumber: "M365_Copilot", name: "Microsoft 365 Copilot" },
	{ skuId: "ad9c22b3-52d7-4e7e-973c-88121ea96436", partNumber: "Microsoft_365_Copilot_EDU", name: "Microsoft 365 Copilot (Education Faculty)" },
];

/**
 * The apps Copilot is used in, as Shield360 groups them. `chat` is Copilot
 * Chat (BizChat, the Microsoft 365 app, Office.com, Edge and Bing hosts);
 * `other` is any host not listed (Loop, Whiteboard, Planner, Stream …).
 */
export const M365_COPILOT_APPS = ["word", "excel", "powerpoint", "outlook", "teams", "chat", "onenote", "loop", "other"] as const;
export type M365CopilotApp = (typeof M365_COPILOT_APPS)[number];

/** The usage report's per-app last-activity fields, as the JSON report names them (lower-cased for matching CSV headers too). */
export const USAGE_REPORT_APP_FIELDS: Record<string, M365CopilotApp> = {
	wordcopilotlastactivitydate: "word",
	excelcopilotlastactivitydate: "excel",
	powerpointcopilotlastactivitydate: "powerpoint",
	outlookcopilotlastactivitydate: "outlook",
	microsoftteamscopilotlastactivitydate: "teams",
	copilotchatlastactivitydate: "chat",
	onenotecopilotlastactivitydate: "onenote",
	loopcopilotlastactivitydate: "loop",
};

/** A CopilotInteraction audit record's AppHost, as an app. */
export function appForHost(host: string): M365CopilotApp {
	const h = (host || "").toLowerCase();
	if (h.startsWith("word")) return "word";
	if (h.startsWith("excel")) return "excel";
	if (h.startsWith("powerpoint")) return "powerpoint";
	if (h.startsWith("outlook")) return "outlook";
	if (h === "teams") return "teams";
	if (h.startsWith("onenote")) return "onenote";
	if (h === "loop") return "loop";
	if (["bizchat", "bing", "office", "m365app", "edge", "officecopilotnotebook", "officecopilotsearchanswer"].includes(h)) return "chat";
	return "other";
}

/** An interaction-history appClass (e.g. IPM.SkypeTeams.Message.Copilot.Word), as an app. */
export function appForClass(appClass: string): M365CopilotApp {
	const last = (appClass || "").split(".").pop() || "";
	if (/^bizchat$/i.test(last)) return "chat";
	return appForHost(last);
}

/** Least-privilege application permissions, per part of the connector. */
export const M365_COPILOT_PERMISSIONS = {
	/** Always: which Copilot licences exist and who holds one. */
	licences: ["LicenseAssignment.Read.All", "User.Read.All"],
	/** Usage reports: last activity per person and app. */
	usageReports: ["Reports.Read.All"],
	/** Purview audit records, through the Office 365 Management Activity API. */
	auditEvents: ["ActivityFeed.Read (Office 365 Management APIs)"],
	/** Copilot interaction history (export API). */
	interactionHistory: ["AiEnterpriseInteraction.Read.All"],
} as const;

/** How long the Management Activity API keeps content, and the widest window one listing may ask for. */
export const AUDIT_RETENTION_DAYS = 7;
export const AUDIT_WINDOW_HOURS = 24;
/** CopilotInteraction's record type in the Management Activity API schema. */
export const COPILOT_INTERACTION_RECORD_TYPE = 261;
