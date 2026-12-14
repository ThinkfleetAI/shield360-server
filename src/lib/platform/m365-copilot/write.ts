import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getAccountHashKey, getAiAccountSettings } from "@/lib/platform/ai-accounts/settings";
import { companyDomains } from "@/lib/platform/ai-accounts/facts";
import { directoryOf } from "@/lib/platform/spend/mirror-seats";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { encryptValue } from "@/utils/crypto";
import { M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_INTERACTIONS_TABLE } from "./constants";
import { storePerson, type IdentityContext } from "./identity";
import type { M365Result, M365Watermarks } from "./source";

// SHIELD: Microsoft 365 Copilot — writing what a sync read into each tenant's
// ClickHouse. Activity is replaced whole on every sync that read the report
// (it is a snapshot of each person's last use per app); interactions are
// appended, keyed by record id, so a re-read window never doubles them.

const chTime = (iso: string) => iso.replace("T", " ").replace("Z", "");

async function run(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector({ table, values: values.slice(i, i + 5000) }, "insert", tenantId);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

/** What the identity rules need for one organisation and tenant. */
export async function identityContext(organisationId: string | null, tenantId: string, result: Pick<M365Result, "users">): Promise<IdentityContext> {
	const members = new Set<string>();
	for (const u of result.users) {
		if (u.guest) continue;
		if (u.upn) members.add(u.upn);
		if (u.mail) members.add(u.mail);
	}
	if (!organisationId) {
		// No organisation, no key: nothing beyond the members is kept at all.
		return { members, companyDomains: new Set(), settings: { captureEmails: false, storePersonalEmails: false }, hashKey: "", directory: await directoryOf(tenantId) };
	}
	const [{ settings }, hashKey, memberEmails, directory] = await Promise.all([
		getAiAccountSettings(organisationId),
		getAccountHashKey(organisationId),
		prisma.organisationUser
			.findMany({ where: { organisationId }, select: { user: { select: { email: true } } }, take: 5000 })
			.then((rows) => rows.map((r) => r.user?.email || ""))
			.catch(() => [] as string[]),
		directoryOf(tenantId),
	]);
	return { members, companyDomains: companyDomains(settings, memberEmails), settings, hashKey, directory };
}

export async function writeM365Tenant(tenantId: string, connectorId: string, result: M365Result, ctx: IdentityContext, syncedAt: Date) {
	const at = chTime(syncedAt.toISOString());
	const scope = `${tenantPredicate(tenantId)} AND connector_id = '${esc(connectorId)}'`;
	const people = new Map<string, ReturnType<typeof storePerson>>();
	const person = (upn: string) => {
		let p = people.get(upn);
		if (!p) {
			p = storePerson(upn, ctx);
			people.set(upn, p);
		}
		return p;
	};

	if (result.activityRead) {
		await insert(
			M365_COPILOT_ACTIVITY_TABLE,
			result.activity.map((a) => {
				const p = person(a.upn);
				return {
					database_config_id: tenantId,
					connector_id: connectorId,
					user: p.user,
					user_hash: p.userHash,
					user_name: p.userName,
					display_name: p.full ? a.displayName.slice(0, 200) : "",
					app: a.app,
					last_activity: a.lastActivity,
					report_date: a.reportDate || a.lastActivity,
					synced_at: at,
				};
			}),
			tenantId
		);
		await run(`DELETE FROM ${M365_COPILOT_ACTIVITY_TABLE} WHERE ${scope} AND synced_at < '${at}'`, tenantId);
	}

	await insert(
		M365_COPILOT_INTERACTIONS_TABLE,
		result.interactions.map((i) => {
			const p = person(i.upn);
			return {
				database_config_id: tenantId,
				connector_id: connectorId,
				source: i.source,
				record_id: i.recordId,
				user: p.user,
				user_hash: p.userHash,
				user_name: p.userName,
				app: i.app,
				host: i.host,
				created_at: chTime(i.createdAt),
				thread_id: i.threadId,
				interaction_type: i.interactionType,
				prompts: i.prompts,
				responses: i.responses,
				resources: i.resources,
				sensitivity_labels: i.sensitivityLabels,
				policy_hits: i.policyHits,
				jailbreak: i.jailbreak ? 1 : 0,
				xpia: i.xpia ? 1 : 0,
				web_search: i.webSearch ? 1 : 0,
				models: i.models,
				// SHIELD: the text only when the organisation opted in, and encrypted at rest.
				content: i.content ? encryptValue(i.content) : "",
				synced_at: at,
			};
		}),
		tenantId
	);
}

/** Keeps the connector's watermarks, beside whatever else its metadata holds. */
export async function saveWatermarks(connectorId: string, watermarks: M365Watermarks) {
	const latest = await prisma.connectorInstance.findUnique({ where: { id: connectorId }, select: { metadata: true } });
	await prisma.connectorInstance.update({
		where: { id: connectorId },
		data: { metadata: JSON.stringify({ ...parseObject(latest?.metadata), m365: watermarks }) },
	});
}

export function watermarksOf(metadata: string): M365Watermarks {
	const m = parseObject(parseObject(metadata).m365);
	const iso = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);
	return { auditUntil: iso(m.auditUntil), exportUntil: iso(m.exportUntil) };
}

/** Removes a connector's activity and interactions from a tenant. */
export async function deleteM365Data(tenantId: string, connectorId: string) {
	for (const table of [M365_COPILOT_ACTIVITY_TABLE, M365_COPILOT_INTERACTIONS_TABLE]) {
		await run(`DELETE FROM ${table} WHERE ${tenantPredicate(tenantId)} AND connector_id = '${esc(connectorId)}'`, tenantId).catch(() => undefined);
	}
}
