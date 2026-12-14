import { intelligenceDataCollector } from "@/lib/platform/common";
import type { Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { tokenFor } from "@/lib/platform/retention/sensitive";
import { GUARD_APP_SQL } from "@/lib/security/app-identity";
import { DEFAULT_SEVERITY, type SensitiveEntity } from "./types";
import type { StoredFinding } from "./findings";

// SHIELD: sensitive data from guards — what a guard caught (in a coding
// agent, the browser extension, an SDK or the AI proxy) is sensitive data
// someone sent, even when its text was never stored: the browser extension
// keeps no prompt, and a coding agent keeps one only in full content capture.
// Each inspection run copies the guard decisions of its window into the
// findings table, so Sensitive Data lists them beside what the scan found.
//
// Nothing of the value is kept: a guard reports a kind and a keyed
// fingerprint, the finding's sample is the token rebuilt from them
// (`[payment_card:fp_3f9c2a1b]`), and the fingerprint is its match hash, so
// the same value sent twice counts once. The row's identity is the guard
// event, so a later run writes the same row again (the table replaces it).

/** A guard's kind of data as an inspection entity; null for kinds that are not data (a file, a cost pattern, an attack). */
const ENTITY_OF_KIND: Record<string, SensitiveEntity> = {
	api_key: "api_key",
	cloud_credential: "api_key",
	private_key: "private_key",
	password: "credential",
	connection_string: "credential",
	token: "jwt",
	payment_card: "payment_card",
	ssn: "national_id",
	iban: "bank_account",
	email: "email",
	phone: "phone",
	ip_address: "ip_address",
};

export function entityOfGuardKind(kind: string): SensitiveEntity | null {
	return Object.prototype.hasOwnProperty.call(ENTITY_OF_KIND, kind) ? ENTITY_OF_KIND[kind] : null;
}

/** Guard decisions read per run. */
export const GUARD_CATCHES_LIMIT = 2000;
const FINGERPRINT = /^[0-9a-f]{8,64}$/;
const TARGET = /^[a-z_]{1,32}$/;

export const GUARD_FINDING_SOURCE = "guard";
const CONNECTOR = "guard";

export type GuardCatchRow = {
	event_id: string;
	occurred: string;
	client: string;
	source: string;
	target: string;
	user_name: string;
	host_name: string;
	app_name: string;
	findings: string;
};

/** A time as ClickHouse reads it (UTC). */
const ch = (date: Date) => `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;

export function guardCatchesQuery(tenantId: string, window: Window): string {
	return `SELECT event_id, toString(occurred_at) AS occurred, client, source, target, user_name, host_name,
			${GUARD_APP_SQL} AS app_name, findings
		FROM ${COLLECTOR_TABLES.guardEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)} AND findings != ''
		ORDER BY occurred_at DESC LIMIT ${GUARD_CATCHES_LIMIT}`;
}

/** A guard decision's data findings as inspection findings. Pure. */
export function findingsOfGuardRows(rows: GuardCatchRow[], scanId: string): StoredFinding[] {
	const out: StoredFinding[] = [];
	for (const r of rows) {
		let list: unknown;
		try {
			list = JSON.parse(r.findings || "[]");
		} catch {
			continue;
		}
		if (!Array.isArray(list)) continue;
		const at = new Date(`${String(r.occurred || "").replace(" ", "T")}Z`);
		list.slice(0, 20).forEach((f, index) => {
			if (!f || typeof f !== "object") return;
			const kind = typeof (f as { kind?: unknown }).kind === "string" ? (f as { kind: string }).kind : "";
			const entity = entityOfGuardKind(kind);
			if (!entity) return;
			const raw = (f as { fingerprint?: unknown }).fingerprint;
			const fingerprint = typeof raw === "string" && FINGERPRINT.test(raw) ? raw : "";
			out.push({
				subjectId: String(r.event_id || ""),
				source: GUARD_FINDING_SOURCE,
				field: `guard.${TARGET.test(r.target) ? r.target : "prompt"}`,
				entity,
				severity: DEFAULT_SEVERITY[entity],
				confidence: 1,
				start: index,
				length: 0,
				matchHash: fingerprint || `${r.event_id}:${index}`,
				excerpt: tokenFor(kind, fingerprint),
				ruleId: `guard.${kind}`,
				scanId,
				connectorType: CONNECTOR,
				userName: r.user_name || "",
				hostName: r.host_name || "",
				// The app, else the client it was caught in (claude-code, claude-web), as the Where column shows.
				serviceName: r.app_name || r.client || "",
				foundAt: Number.isNaN(at.getTime()) ? new Date() : at,
			});
		});
	}
	return out.filter((f) => f.subjectId);
}

export async function readGuardCatches(tenantId: string, window: Window, scanId: string): Promise<StoredFinding[]> {
	const query = guardCatchesQuery(tenantId, window);
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) throw err instanceof Error ? err : new Error(typeof err === "string" ? err : "Guard decisions could not be read.");
	return findingsOfGuardRows((data || []) as GuardCatchRow[], scanId);
}
