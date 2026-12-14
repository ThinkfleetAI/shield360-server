/**
 * Session-start memory delivery (POST /api/collector/device/memory-context).
 *
 * An enrolled machine's collector asks, every so often, for a ready-to-inject
 * block of memory for the person signed in and each workspace they have
 * recently opened a coding agent in. The collector caches the answer; the
 * coding-agent hooks read that cache at session start and never call the
 * network themselves.
 *
 * Rules, in order:
 *
 * - Opt-in. Only memory connectors an administrator switched on for delivery
 *   (`sessionStartDelivery`) in the machine's own project and environment
 *   are read. None switched on: `enabled: false`, and the machine clears its
 *   cache.
 * - Whose memory. A connector set to "each person's own" is read only for a
 *   VERIFIED person, and today there is none: the account name a machine
 *   enrolled with and the `user` it sends are both whatever the machine
 *   says, and anyone holding the organisation's install key can enroll as
 *   "alice". Directory matches (identity sync) are keyed on the same
 *   self-reported account and host names, so they are no proof either. Until
 *   a machine's person is verified (admin-confirmed device owner, or OIDC
 *   sign-in at enrollment) and each connector maps that person to its own
 *   user id, per-person connectors deliver nothing; see
 *   `verifiedMemoryPerson`. A vendor with no notion of a person (no
 *   `filtersByUser`) is never read per person at all.
 * - Shared means shared. A "shared" connector is read with no person filter
 *   and everything the vendor ties to a person is left out of the block.
 * - Scanned. Every memory (or a vendor's whole block) is checked for prompt
 *   injection — a hit leaves it out — and every secret or personal value in
 *   what remains is replaced by its token. The block is then framed as
 *   reference material, never instructions.
 * - Fail-safe and bounded. A connector that errors or is slow contributes
 *   nothing; the rest still answer. Each vendor call is aborted at its time
 *   limit and the whole answer at a deadline, and answers are cached briefly
 *   per connector and workspace, so one machine cannot keep vendor calls
 *   running. Nothing here can stop a session: the worst outcome is no
 *   context.
 * - Audited. Every answer that delivered something writes one access record
 *   (counts and connector ids, never the memory text).
 */

import { randomBytes } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig, writeAuditEvent } from "@/lib/audit/record";
import { ensureMemoryAdaptersRegistered } from "@/lib/platform/connectors/memory/bootstrap";
import { createMemoryAdapter } from "@/lib/platform/connectors/memory/registry";
import { buildMemoryContext, estimateTokens, trimToBudget } from "@/lib/platform/connectors/memory/context";
import {
	MEMORY_DELIVERY_BRAIN_SETTING,
	MEMORY_DELIVERY_SETTING,
	MEMORY_DELIVERY_SUBJECT_SETTING,
} from "@/lib/platform/connectors/memory/config-fields";
import { maskText } from "@/lib/platform/retention/sensitive";
import { scanForInjection } from "@/lib/security/injection/detector";

export const MEMORY_CONTEXT_MAX_WORKSPACES = 20;
/** The request body, at most. The largest valid one is a few KB. */
export const MEMORY_CONTEXT_MAX_BODY_BYTES = 64 * 1024;
/** Connectors read for one machine, at most. */
export const MEMORY_CONTEXT_MAX_CONNECTORS = 3;
/** Tokens one workspace's block may use across every connector. */
export const MEMORY_CONTEXT_TOKEN_BUDGET = 1_500;
/** How long the machine may use an answer before it must ask again. */
export const MEMORY_CONTEXT_TTL_SECONDS = 6 * 60 * 60;
/** One vendor call's time limit. */
export const MEMORY_CONTEXT_CALL_TIMEOUT_MS = 8_000;
/** The whole answer's deadline: calls not finished by then contribute nothing. */
export const MEMORY_CONTEXT_DEADLINE_MS = 20_000;
/** How long one connector's block for one workspace is reused across machines. */
export const MEMORY_CONTEXT_CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 1_000;
/** Vendor calls in flight at once for one request. */
const CONCURRENCY = 4;
const MAX_PERSON = 128;
const MAX_REPO = 200;
const MAX_NAME = 100;

const WORKSPACE_KEY = /^[a-f0-9]{16,64}$/;
/** owner/name, or a bare name: letters, digits, dot, dash, underscore, slash. */
const SAFE_LABEL = /^[A-Za-z0-9._\-/]+$/;

export type MemoryWorkspace = { key: string; repo?: string; name?: string };

export type MemoryContextRequest = { user: string; workspaces: MemoryWorkspace[] };

export type MemoryContextEntry = {
	key: string;
	context: string;
	memories: number;
	/** Memories (or vendor blocks) left out because they looked like prompt injection. */
	withheld: number;
};

export type MemoryContextAnswer = {
	enabled: boolean;
	ttlSeconds: number;
	contexts: MemoryContextEntry[];
};

export type DeliveryConnector = {
	id: string;
	type: string;
	name: string;
	settings: Record<string, unknown>;
	secretRef: string | null;
	projectId: string | null;
	environment: string;
	subject: "person" | "shared";
	brainId?: string;
};

function asObject(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function label(value: unknown, max: number): string | undefined | null {
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string") return null;
	const v = value.trim();
	if (!v) return undefined;
	return v.length <= max && SAFE_LABEL.test(v) ? v : null;
}

/** Validates the request body. Null for anything malformed. */
export function parseMemoryContextRequest(raw: unknown): MemoryContextRequest | null {
	const body = asObject(raw);
	if (!body) return null;
	const user = typeof body.user === "string" ? body.user.trim() : "";
	if (user.length > MAX_PERSON) return null;
	if (!Array.isArray(body.workspaces) || body.workspaces.length > MEMORY_CONTEXT_MAX_WORKSPACES) return null;
	const workspaces: MemoryWorkspace[] = [];
	const seen = new Set<string>();
	for (const item of body.workspaces) {
		const ws = asObject(item);
		if (!ws || typeof ws.key !== "string" || !WORKSPACE_KEY.test(ws.key)) return null;
		const repo = label(ws.repo, MAX_REPO);
		const name = label(ws.name, MAX_NAME);
		if (repo === null || name === null) return null;
		if (seen.has(ws.key)) continue;
		seen.add(ws.key);
		workspaces.push({ key: ws.key, ...(repo ? { repo } : {}), ...(name ? { name } : {}) });
	}
	return { user, workspaces };
}

function parseSettings(raw: string): Record<string, unknown> {
	try {
		return asObject(JSON.parse(raw || "{}")) || {};
	} catch {
		return {};
	}
}

/** The connector rows that opted in, as delivery reads them. */
export function deliveryConnectorOf(row: {
	id: string;
	type: string;
	name: string;
	settings: string;
	secretRef: string | null;
	projectId: string | null;
	environment: string;
}): DeliveryConnector | null {
	const settings = parseSettings(row.settings);
	if (settings[MEMORY_DELIVERY_SETTING] !== true) return null;
	const brain = settings[MEMORY_DELIVERY_BRAIN_SETTING];
	return {
		id: row.id,
		type: row.type,
		name: row.name,
		settings,
		secretRef: row.secretRef,
		projectId: row.projectId,
		environment: row.environment,
		// Anything but an explicit "shared" is per person: the narrower reading.
		subject: settings[MEMORY_DELIVERY_SUBJECT_SETTING] === "shared" ? "shared" : "person",
		...(typeof brain === "string" && brain.trim() ? { brainId: brain.trim() } : {}),
	};
}

/**
 * One memory's (or one vendor block's) text as it may be delivered: null
 * when it looks like prompt injection, otherwise with every secret and
 * personal value tokenised.
 */
export function sanitizeMemoryText(text: string, counters: { withheld: number }): string | null {
	if (scanForInjection(text, { source: "context" }).detected) {
		counters.withheld++;
		return null;
	}
	return maskText(text);
}

/** A name safe inside the frame's attribute. */
function attr(value: string): string {
	return value.replace(/[^A-Za-z0-9 ._\-/]/g, "").slice(0, 80);
}

/**
 * Memory text as it may sit inside the frame: no angle brackets, so nothing
 * in it can close a tag (`</memory></shield360-memory>`) or open a fake one.
 * They become look-alike guillemets, which keep code such as `List<string>`
 * readable.
 */
export function neutralizeMemoryText(text: string): string {
	return text.replace(/</g, "\u2039").replace(/>/g, "\u203a");
}

/** A fresh, unguessable marker for one answer's frame. */
export function newFrameBoundary(): string {
	return randomBytes(8).toString("hex");
}

/**
 * The block as the agent sees it: labelled, stated to be reference only, and
 * fenced by tags carrying a per-answer random `boundary` named in the
 * preamble. Memory text is neutralised, so it can neither close the fence
 * nor guess the boundary.
 */
export function frameMemoryContext(
	parts: { name: string; context: string }[],
	boundary: string = newFrameBoundary()
): string {
	const present = parts.filter((p) => p.context.trim());
	if (!present.length) return "";
	const b = attr(boundary).replace(/[^A-Za-z0-9]/g, "") || newFrameBoundary();
	const sections = present.map(
		(p) => `<memory boundary="${b}" source="${attr(p.name)}">\n${neutralizeMemoryText(p.context.trim())}\n</memory boundary="${b}">`
	);
	return `<shield360-memory boundary="${b}">\n${getMessage().MEMORY_CONTEXT_PREAMBLE(b)}\n\n${sections.join("\n\n")}\n</shield360-memory boundary="${b}">`;
}

/**
 * Runs `run` with a signal that aborts at `ms` or when `parent` aborts, and
 * gives up waiting at the same moment. The signal reaches the vendor fetch
 * (MemorySourceDescriptor.signal), so a call that timed out stops rather than
 * running on in the background.
 */
async function withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, ms: number, parent: AbortSignal): Promise<T> {
	if (parent.aborted) throw new Error("deadline");
	const controller = new AbortController();
	const abort = () => controller.abort();
	parent.addEventListener("abort", abort, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const stop = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			controller.abort();
			reject(new Error("timeout"));
		}, ms);
		controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
	});
	try {
		return await Promise.race([run(controller.signal), stop]);
	} finally {
		clearTimeout(timer);
		parent.removeEventListener("abort", abort);
		controller.abort();
	}
}

async function pool<T>(
	tasks: (() => Promise<T>)[],
	size: number,
	signal: AbortSignal
): Promise<PromiseSettledResult<T>[]> {
	const results: PromiseSettledResult<T>[] = new Array(tasks.length);
	let next = 0;
	async function worker() {
		while (next < tasks.length) {
			const index = next++;
			if (signal.aborted) {
				// Past the deadline: nothing new starts.
				results[index] = { status: "rejected", reason: new Error("deadline") };
				continue;
			}
			try {
				results[index] = { status: "fulfilled", value: await tasks[index]() };
			} catch (reason) {
				results[index] = { status: "rejected", reason };
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, worker));
	return results;
}

type CachedPart = { part: Part; expires: number };
const partCache = new Map<string, CachedPart>();

function cacheKey(connector: DeliveryConnector, ws: MemoryWorkspace, person: string | undefined): string {
	return [connector.id, connector.subject, connector.brainId || "", connector.subject === "person" ? person || "" : "", workspaceQuery(ws) || ""].join("\u0000");
}

function cachedPart(key: string, now: number): Part | undefined {
	const hit = partCache.get(key);
	if (!hit) return undefined;
	if (hit.expires <= now) {
		partCache.delete(key);
		return undefined;
	}
	return hit.part;
}

function rememberPart(key: string, part: Part, now: number): void {
	partCache.delete(key);
	partCache.set(key, { part, expires: now + MEMORY_CONTEXT_CACHE_TTL_MS });
	// Map keeps insertion order: drop the oldest past the cap.
	while (partCache.size > CACHE_MAX_ENTRIES) {
		const oldest = partCache.keys().next().value;
		if (oldest === undefined) break;
		partCache.delete(oldest);
	}
}

/** Test-only. */
export function __clearMemoryContextCacheForTests(): void {
	partCache.clear();
}

/** What steers retrieval for a workspace: its repository, else its name. Nothing for the default. */
export function workspaceQuery(ws: MemoryWorkspace): string | undefined {
	return ws.repo || ws.name || undefined;
}

type Part = { name: string; context: string; memories: number; withheld: number };

function adapterFor(connector: DeliveryConnector, signal?: AbortSignal) {
	return createMemoryAdapter({
		type: connector.type,
		id: connector.id,
		settings: connector.settings,
		secretRef: connector.secretRef,
		projectId: connector.projectId,
		name: connector.name,
		environment: connector.environment,
		...(signal ? { signal } : {}),
	});
}

/** True when the connector's vendor narrows to one person rather than ignoring the filter. */
export function connectorFiltersByUser(connector: DeliveryConnector): boolean {
	return adapterFor(connector)?.capabilities().filtersByUser === true;
}

async function partFor(
	connector: DeliveryConnector,
	ws: MemoryWorkspace,
	person: string | undefined,
	tokenBudget: number,
	deadline: AbortSignal
): Promise<Part> {
	const counters = { withheld: 0 };
	const result = await withDeadline(
		async (signal) => {
			const adapter = adapterFor(connector, signal);
			if (!adapter) return null;
			return buildMemoryContext(
				adapter,
				{
					query: workspaceQuery(ws),
					userId: connector.subject === "person" ? person : undefined,
					sharedOnly: connector.subject === "shared",
					brainId: connector.brainId,
					tokenBudget,
				},
				{ sanitize: (text) => sanitizeMemoryText(text, counters) }
			);
		},
		MEMORY_CONTEXT_CALL_TIMEOUT_MS,
		deadline
	);
	if (!result) return { name: connector.name, context: "", memories: 0, withheld: 0 };
	return {
		name: connector.name,
		context: result.context,
		memories: result.memoryIds.length || (result.context ? 1 : 0),
		withheld: counters.withheld,
	};
}

/**
 * The person whose own memory this machine may receive, as the vendor user
 * id to read — always a stored, verified value, never the spelling the
 * machine sent. Undefined today, for every machine: nothing in the platform
 * verifies who uses a machine. The enrolled account name and the request's
 * `user` are self-reported, and directory matches are keyed on those same
 * self-reported names. So per-person connectors deliver nothing until a
 * verified device-to-person link exists (admin-confirmed device owner, or
 * OIDC sign-in at enrollment) together with a per-connector map from that
 * person to the vendor's user id.
 */
export async function verifiedMemoryPerson(_device: { id: string; databaseConfigId: string }): Promise<string | undefined> {
	return undefined;
}

/**
 * Builds the answer for one machine. `connectors` are the opted-in ones;
 * `person` is a verified vendor user id (see `verifiedMemoryPerson`), or
 * undefined. With nothing usable the answer is `enabled: false`, so the
 * machine clears its cache and stops recording workspaces.
 */
export async function buildDeliveryAnswer(
	connectors: DeliveryConnector[],
	workspaces: MemoryWorkspace[],
	person: string | undefined,
	options: { now?: number } = {}
): Promise<MemoryContextAnswer> {
	// A per-person connector needs a verified person and a vendor that
	// actually narrows to them; otherwise it has nothing to give.
	const usable = connectors
		.filter((c) => c.subject === "shared" || (!!person && connectorFiltersByUser(c)))
		.slice(0, MEMORY_CONTEXT_MAX_CONNECTORS);
	if (!usable.length) return { enabled: false, ttlSeconds: MEMORY_CONTEXT_TTL_SECONDS, contexts: [] };
	const perConnector = Math.max(100, Math.floor(MEMORY_CONTEXT_TOKEN_BUDGET / usable.length));
	const now = options.now ?? Date.now();
	const deadline = new AbortController();
	const deadlineTimer = setTimeout(() => deadline.abort(), MEMORY_CONTEXT_DEADLINE_MS);
	const tasks = workspaces.flatMap((ws) =>
		usable.map((connector) => async () => {
			const key = cacheKey(connector, ws, person);
			const hit = cachedPart(key, now);
			if (hit) return hit;
			const part = await partFor(connector, ws, person, perConnector, deadline.signal);
			rememberPart(key, part, now);
			return part;
		})
	);
	let settled: PromiseSettledResult<Part>[];
	try {
		settled = await pool(tasks, CONCURRENCY, deadline.signal);
	} finally {
		clearTimeout(deadlineTimer);
		deadline.abort();
	}
	const contexts: MemoryContextEntry[] = workspaces.map((ws, wi) => {
		const parts = usable
			.map((_, ci) => settled[wi * usable.length + ci])
			.filter((r): r is PromiseFulfilledResult<Part> => r?.status === "fulfilled")
			.map((r) => ({ ...r.value, context: trimToBudget(r.value.context, perConnector) }));
		// Each part is held to its share before framing, so the frame is never cut.
		const context = frameMemoryContext(parts);
		return {
			key: ws.key,
			context,
			memories: context ? parts.reduce((n, p) => n + (p.context ? p.memories : 0), 0) : 0,
			withheld: parts.reduce((n, p) => n + p.withheld, 0),
		};
	});
	return { enabled: true, ttlSeconds: MEMORY_CONTEXT_TTL_SECONDS, contexts };
}

/** The machine's project and environment, and the opted-in memory connectors there. */
export async function deliveryConnectorsFor(databaseConfigId: string): Promise<DeliveryConnector[]> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { projectId: true, environment: true },
	});
	if (!config?.projectId) return [];
	const rows = await prisma.connectorInstance.findMany({
		where: { projectId: config.projectId, category: "memory", environment: config.environment, status: "active" },
		orderBy: [{ createdAt: "asc" }],
		select: { id: true, type: true, name: true, settings: true, secretRef: true, projectId: true, environment: true },
	});
	ensureMemoryAdaptersRegistered();
	return rows.map(deliveryConnectorOf).filter((c): c is DeliveryConnector => !!c);
}

/** One access record for an answer that delivered something. Never throws. */
export async function auditDelivery(
	device: { id: string; databaseConfigId: string; hostname: string },
	person: string | undefined,
	connectors: DeliveryConnector[],
	answer: MemoryContextAnswer
): Promise<void> {
	const delivered = answer.contexts.filter((c) => c.context);
	const withheld = answer.contexts.reduce((n, c) => n + c.withheld, 0);
	if (!delivered.length && !withheld) return;
	const organisationId = await organisationOfConfig(device.databaseConfigId).catch(() => undefined);
	await writeAuditEvent(
		{
			category: "access",
			action: "memory.context.delivered",
			outcome: "success",
			targetType: "collector_device",
			targetId: device.id,
			metadata: {
				hostname: device.hostname,
				person: person || "",
				connectors: connectors.map((c) => c.id).join(",").slice(0, 256),
				workspaces: delivered.length,
				memories: delivered.reduce((n, c) => n + c.memories, 0),
				withheld,
				tokens: delivered.reduce((n, c) => n + estimateTokens(c.context), 0),
			},
		},
		{ actorType: "system", actorId: device.id, organisationId, databaseConfigId: device.databaseConfigId }
	);
}
