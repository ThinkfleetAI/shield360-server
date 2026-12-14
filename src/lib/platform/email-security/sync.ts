import { randomUUID } from "crypto";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { connectorContext } from "@/lib/platform/connectors/pull/secrets";
import { SyncOutcome, tenantsOf } from "@/lib/platform/connectors/pull/schedule";
import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DIRECTORY_PEOPLE_TABLE } from "@/lib/platform/identity/table-details";
import prisma from "@/lib/prisma";
import { analyzeMessage, type GraphMessage } from "./analysis";
import { notifyEmailThreat, type EmailThreatPayload } from "./notify";
import { EMAIL_THREATS_TABLE } from "./table-details";
import type { EmailThreatSeverity, EmailThreatType } from "./types";

type EmailSecurityRow = {
	id: string;
	type: string;
	name: string;
	projectId: string | null;
	environment: string;
	settings: string;
	secretRef: string | null;
	metadata: string;
};

type MicrosoftCredentials = { tenantId: string; clientId: string; clientSecret: string };
type MicrosoftOptions = { graphBase?: string; authorityBase?: string } & NetworkPolicy;

const CONNECTOR_ID = /^email_security:[A-Za-z0-9-]{1,64}$/;
const MAX_USERS = 10_000;

async function token(c: MicrosoftCredentials, scope: string, o: MicrosoftOptions): Promise<string> {
	if (!c.tenantId || !c.clientId || !c.clientSecret) throw new Error("Set the tenant id, client id and client secret.");
	const authority = (o.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	const res = await gatewayJson<{ access_token?: string }>(
		`${authority}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope }).toString(),
		},
		o,
	);
	if (!res.access_token) throw new Error("Microsoft returned no access token.");
	return res.access_token;
}

async function allPages<T>(url: string, bearer: string, o: NetworkPolicy, max: number): Promise<T[]> {
	const out: T[] = [];
	let next: string | undefined = url;
	while (next && out.length < max) {
		const page: { value?: T[]; "@odata.nextLink"?: string } = await gatewayJson(next, { headers: { Authorization: `Bearer ${bearer}` } }, o);
		out.push(...(page.value || []));
		next = page["@odata.nextLink"];
	}
	return out.slice(0, max);
}

type GraphUser = { id: string; userPrincipalName?: string; mail?: string };

async function listMailboxUsers(graph: string, bearer: string, o: NetworkPolicy): Promise<GraphUser[]> {
	return allPages<GraphUser>(
		`${graph}/users?$select=id,userPrincipalName,mail&$filter=accountEnabled eq true&$top=999`,
		bearer,
		o,
		MAX_USERS,
	);
}

async function fetchMessages(graph: string, userId: string, bearer: string, o: NetworkPolicy, max: number, since?: string): Promise<GraphMessage[]> {
	let url = `${graph}/users/${encodeURIComponent(userId)}/messages?$select=id,internetMessageId,sender,from,replyTo,toRecipients,subject,body,internetMessageHeaders,hasAttachments,receivedDateTime&$top=50&$orderby=receivedDateTime desc`;
	if (since) url += `&$filter=receivedDateTime ge ${since}`;
	return allPages<GraphMessage>(url, bearer, o, max);
}

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

async function run(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	if (!values.length) return;
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector({ table, values: values.slice(i, i + 5000) }, "insert", tenantId);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

async function readTable<T>(query: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}

async function getOrgDomains(tenantId: string): Promise<Set<string>> {
	const rows = await readTable<{ email: string }>(
		`SELECT DISTINCT email FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND email != '' LIMIT 10000`,
		tenantId,
	).catch(() => []);
	const domains = new Set<string>();
	for (const r of rows) {
		const domain = (r.email.split("@")[1] || "").toLowerCase();
		if (domain) domains.add(domain);
	}
	return domains;
}

async function getExecutiveUpns(tenantId: string): Promise<Set<string>> {
	const rows = await readTable<{ upn: string }>(
		`SELECT DISTINCT upn FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND job_title IN ('CEO','CFO','COO','CTO','CIO','CISO','President','Vice President','VP','Director','Managing Director','Partner','General Counsel','Chief') LIMIT 500`,
		tenantId,
	).catch(() => []);
	return new Set(rows.map((r) => r.upn.toLowerCase()));
}

async function lastScanTime(tenantId: string, connectorId: string): Promise<string | undefined> {
	const rows = await readTable<{ latest: string }>(
		`SELECT max(detected_at) AS latest FROM ${EMAIL_THREATS_TABLE} WHERE ${tenantPredicate(tenantId)} AND connector_id = '${esc(connectorId)}'`,
		tenantId,
	).catch(() => []);
	const ts = rows[0]?.latest;
	if (!ts || ts === "1970-01-01 00:00:00" || ts === "0000-00-00 00:00:00") return undefined;
	return new Date(ts).toISOString();
}

async function writeTenant(
	tenantId: string,
	connectorId: string,
	threats: Array<{
		threatId: string;
		detectedAt: Date;
		messageId: string;
		internetMessageId: string;
		senderAddress: string;
		senderDisplayName: string;
		recipientAddress: string;
		subjectHash: string;
		threatType: string | null;
		severity: string | null;
		confidence: number;
		signals: unknown[];
		senderDomain: string;
		spfResult: string;
		dkimResult: string;
		dmarcResult: string;
		replyToMismatch: boolean;
		linkCount: number;
		suspiciousLinkCount: number;
		hasAttachment: boolean;
	}>,
	syncedAt: Date,
) {
	const at = chTime(syncedAt);
	await insert(
		EMAIL_THREATS_TABLE,
		threats.map((t) => ({
			database_config_id: tenantId,
			connector_id: connectorId,
			threat_id: t.threatId,
			detected_at: chTime(t.detectedAt),
			message_id: t.messageId,
			internet_message_id: t.internetMessageId,
			sender_address: t.senderAddress,
			sender_display_name: t.senderDisplayName,
			recipient_address: t.recipientAddress,
			subject_hash: t.subjectHash,
			threat_type: t.threatType || "phishing",
			severity: t.severity || "low",
			confidence: t.confidence,
			signals: JSON.stringify(t.signals),
			sender_domain: t.senderDomain,
			spf_result: t.spfResult,
			dkim_result: t.dkimResult,
			dmarc_result: t.dmarcResult,
			reply_to_mismatch: t.replyToMismatch ? 1 : 0,
			link_count: t.linkCount,
			suspicious_link_count: t.suspiciousLinkCount,
			has_attachment: t.hasAttachment ? 1 : 0,
			status: "open",
			synced_at: at,
		})),
		tenantId,
	);
}

type NotificationTargets = {
	webhookUrl?: string;
	emailAddress?: string;
	teamsWebhookUrl?: string;
	slackWebhookUrl?: string;
	pagerdutyRoutingKey?: string;
};

async function getNotificationTargets(tenantId: string): Promise<NotificationTargets | null> {
	try {
		const row = await prisma.accountProtectionConfig.findUnique({ where: { databaseConfigId: tenantId } });
		if (!row) return null;
		const targets: NotificationTargets = {
			webhookUrl: row.webhookUrl || undefined,
			emailAddress: row.emailAddress || undefined,
			teamsWebhookUrl: row.teamsWebhookUrl || undefined,
			slackWebhookUrl: row.slackWebhookUrl || undefined,
			pagerdutyRoutingKey: row.pagerdutyRoutingKey || undefined,
		};
		if (!targets.webhookUrl && !targets.teamsWebhookUrl && !targets.slackWebhookUrl && !targets.pagerdutyRoutingKey) return null;
		return targets;
	} catch {
		return null;
	}
}

export async function syncEmailSecurityConnector(row: EmailSecurityRow): Promise<SyncOutcome> {
	if (!CONNECTOR_ID.test(row.id)) return { ok: false, message: "Not an email security connector." };
	const tenants = await tenantsOf(row);
	if (!tenants.length) return { ok: false, message: `No database in ${row.environment} to write to.` };

	const c = connectorContext(row, tenants[0]);
	const s = c.settings;
	const creds: MicrosoftCredentials = {
		tenantId: String(s.tenantId || ""),
		clientId: String(s.clientId || ""),
		clientSecret: await c.secret("clientSecret"),
	};
	const opts: MicrosoftOptions = {
		graphBase: c.text("graphBase"),
		authorityBase: c.text("authorityBase"),
		...c.network,
	};
	const graph = (opts.graphBase || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
	const maxMessages = Math.min(Math.max(Number(s.maxMessagesPerRun) || 500, 50), 5000);

	const bearer = await token(creds, "https://graph.microsoft.com/.default", opts);
	const users = await listMailboxUsers(graph, bearer, opts);
	if (!users.length) return { ok: true, message: "No enabled mailbox users found.", threats: 0, users: 0 };

	const syncedAt = new Date();
	let totalThreats = 0;
	let totalMessages = 0;
	let messagesRemaining = maxMessages;

	const notifTargets = await getNotificationTargets(tenants[0]);

	for (const tenant of tenants) {
		const [orgDomains, executiveUpns, since] = await Promise.all([
			getOrgDomains(tenant),
			getExecutiveUpns(tenant),
			lastScanTime(tenant, row.id),
		]);

		const threats: Array<ReturnType<typeof analyzeMessage> & { threatId: string; detectedAt: Date }> = [];

		for (const user of users) {
			if (messagesRemaining <= 0) break;
			const perUser = Math.min(Math.ceil(messagesRemaining / Math.max(users.length - users.indexOf(user), 1)), messagesRemaining);
			const messages = await fetchMessages(graph, user.id, bearer, opts, perUser, since).catch(() => [] as GraphMessage[]);
			totalMessages += messages.length;
			messagesRemaining -= messages.length;

			for (const msg of messages) {
				const result = analyzeMessage(msg, orgDomains, executiveUpns);
				if (result.threatType && result.severity) {
					threats.push({
						...result,
						threatId: randomUUID(),
						detectedAt: msg.receivedDateTime ? new Date(msg.receivedDateTime) : syncedAt,
					});
				}
			}
		}

		if (threats.length) {
			await writeTenant(tenant, row.id, threats, syncedAt);
			if (notifTargets) {
				for (const t of threats) {
					if (t.threatType && t.severity) {
						await notifyEmailThreat(notifTargets, {
							threatType: t.threatType as EmailThreatType,
							severity: t.severity as EmailThreatSeverity,
							senderAddress: t.senderAddress,
							senderDisplayName: t.senderDisplayName,
							recipientAddress: t.recipientAddress,
							senderDomain: t.senderDomain,
							confidence: t.confidence,
							signals: t.signals,
							spfResult: t.spfResult,
							dkimResult: t.dkimResult,
							dmarcResult: t.dmarcResult,
							detectedAt: t.detectedAt,
						});
					}
				}
			}
		}
		totalThreats += threats.length;
	}

	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	const message = `Scanned ${count(totalMessages, "message", "messages")} across ${count(users.length, "mailbox", "mailboxes")}. Found ${count(totalThreats, "threat", "threats")}.`;
	return { ok: true, message, threats: totalThreats, messages: totalMessages, users: users.length };
}
