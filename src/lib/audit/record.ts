import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { consoleLog } from "@/utils/log";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { isDemoOrganisationId, isDemoUserId } from "@/lib/demo/config";

// Loaded when a record is written rather than when a route module loads, so
// wrapping a route adds nothing to what importing it pulls in.
const db = async () => (await import("@/lib/prisma")).default;

// Writing audit records: who did what in Shield360, and who looked at what.
//
// Who is resolved the way the request itself was authenticated — a verified
// API key (the middleware sets the config header only after checking it) or
// the signed-in user — and never from anything the caller sends. Request
// bodies are never recorded: they can carry passwords, keys and prompts.
//
// A failure to write a record is logged and never fails the request: the
// action has already happened, and refusing to answer would not undo it.

export type AuditCategory = "change" | "access" | "auth";
export type AuditOutcome = "success" | "denied" | "failed";

export type Actor = {
	// SHIELD: customer portal — a person signed in to the portal (lib/portal/audit.ts).
	actorType: "user" | "api_key" | "system" | "portal_user";
	actorId?: string;
	actorEmail?: string;
	organisationId?: string;
	databaseConfigId?: string;
	/** SHIELD: managed services — "provider:<key>" when a provider's staff member acts under a grant. */
	onBehalfOf?: string;
};

export type AuditRecord = {
	category: AuditCategory;
	action: string;
	outcome: AuditOutcome;
	targetType?: string;
	targetId?: string;
	method?: string;
	path?: string;
	status?: number;
	metadata?: Record<string, unknown>;
};

/** Keeps metadata small and free of anything that looks like a secret. */
// Keys whose value would be a secret. Names of secrets (secretName, secretId)
// are kept: they say what was used, not what it contains.
const SECRET_KEY = /^(password|passwd|pass|secret|token|value|api[-_]?key|authorization|cookie|credentials?|private[-_]?key)$/i;
const MAX_STRING = 256;

export function safeMetadata(input: Record<string, unknown> = {}): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(input).slice(0, 20)) {
		if (SECRET_KEY.test(key) || value === undefined || value === null || value === "") continue;
		if (typeof value === "string") out[key] = value.slice(0, MAX_STRING);
		else if (typeof value === "number" || typeof value === "boolean") out[key] = value;
		else if (value && typeof value === "object" && !Array.isArray(value)) {
			const nested = safeMetadata(value as Record<string, unknown>);
			if (Object.keys(nested).length) out[key] = nested;
		}
	}
	return out;
}

export function outcomeOf(status: number): AuditOutcome {
	if (status === 401 || status === 403) return "denied";
	return status < 400 ? "success" : "failed";
}

function clientOf(request?: Request) {
	const headers = request?.headers;
	// SHIELD: the address the trusted proxy saw, not the client-written
	// leftmost X-Forwarded-For entry or X-Real-IP.
	return {
		ip: clientAddress(headers)?.slice(0, 64) || undefined,
		userAgent: (headers?.get?.("user-agent") || "").slice(0, MAX_STRING) || undefined,
	};
}

export async function organisationOfConfig(databaseConfigId: string): Promise<string | undefined> {
	const prisma = await db();
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId || undefined;
}

/** Who made this request. */
export async function resolveActor(request?: Request): Promise<Actor> {
	const headers = request?.headers;
	const auth = headers?.get?.("Authorization") || "";
	const boundConfigHeader = headers?.get?.(MIDDLEWARE_DATABASE_CONFIG_HEADER)?.trim();

	if (boundConfigHeader && auth.startsWith("Bearer ")) {
		// SHIELD: attribute to the key only when the header names the key's own
		// database config; otherwise the header is the caller's claim, not ours.
		const { getVerifiedApiKey } = await import("@/helpers/server/api-key-binding");
		const key = await getVerifiedApiKey(request);
		if (key) {
			const boundConfig = key.databaseConfigId;
			return {
				actorType: "api_key",
				actorId: key.id,
				actorEmail: `API key "${key.name}"`,
				databaseConfigId: boundConfig,
				organisationId: await organisationOfConfig(boundConfig).catch(() => undefined),
			};
		}
	}

	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser().catch(() => null);
	if (!user) return { actorType: "system" };
	const prisma = await db();
	const membership = await prisma.organisationUser
		.findFirst({ where: { userId: user.id, isCurrent: true }, select: { organisationId: true, role: true } })
		.catch(() => null);
	// SHIELD: managed services — a provider's staff member is recorded as acting for their provider.
	let onBehalfOf: string | undefined;
	if (membership?.role === "provider") {
		const { providerActingFor } = await import("@/lib/managed/access");
		onBehalfOf = await providerActingFor(user.id);
	}
	return {
		actorType: "user",
		actorId: user.id,
		actorEmail: user.email || undefined,
		organisationId: membership?.organisationId,
		...(onBehalfOf ? { onBehalfOf } : {}),
	};
}

/** Writes one record. Never throws. */
export async function writeAuditEvent(record: AuditRecord, actor: Actor, request?: Request): Promise<void> {
	// SHIELD: demo — the demo organisation's audit log is shared by every
	// visitor, so nothing a visitor does is written to it: it would show one
	// prospect another's address and browser. Its seeded history stays.
	if (isDemoUserId(actor.actorId) || isDemoOrganisationId(actor.organisationId)) return;
	try {
		const prisma = await db();
		await prisma.auditEvent.create({
			data: {
				organisationId: actor.organisationId,
				databaseConfigId: actor.databaseConfigId,
				category: record.category,
				action: record.action.slice(0, 128),
				outcome: record.outcome,
				actorType: actor.actorType,
				actorId: actor.actorId,
				actorEmail: actor.actorEmail,
				targetType: record.targetType?.slice(0, 64),
				targetId: record.targetId?.slice(0, MAX_STRING),
				method: record.method,
				path: record.path?.slice(0, MAX_STRING),
				status: record.status,
				metadata: safeMetadata(record.metadata) as object,
				onBehalfOf: actor.onBehalfOf?.slice(0, 128),
				...clientOf(request),
			},
		});
	} catch (err) {
		consoleLog(`Audit record not written: ${err instanceof Error ? err.message : String(err)}`);
	}
}
