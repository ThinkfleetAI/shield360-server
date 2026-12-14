import { randomBytes } from "crypto";
import Redis from "ioredis";
import getMessage from "@/constants/messages";
import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { WINDOW_SIZE } from "@/lib/security/sequence/definitions";
import { classify, fingerprints, type SequenceEvent } from "@/lib/security/sequence/classify";
import { checkWindow, violationId, type Violation } from "@/lib/security/sequence/evaluate";
import { consoleLog } from "@/utils/log";
import { runtimePolicies } from "./store";
import { GATEWAY_COLLECTOR_ID, matchedEvents, recordViolations, type ViolationInput } from "./violations";

// SHIELD: sequence policies in the MCP gateway.
//
// The gateway is stateless per request, so each agent session's recent calls
// live in a small window — in Redis, shared by every pod, or in this
// process's memory without REDIS_URL. A window holds classified events only
// (categories, flags, keyed fingerprints of arguments and results, a masked
// summary), never arguments or results, and expires an hour after its last
// call. Before each call the enabled policies are evaluated with that call
// last; in block mode a violating call is refused with a safe error and
// never reaches the tool.
//
// The gateway sees tool calls and their results, not the person's turns, so
// policies about user turns (confirmation, writes since the last turn) are
// not evaluated here.

const TTL_MS = 60 * 60 * 1000;
const PREFIX = "shield360:seqwin:";

export interface WindowStore {
	load(key: string): Promise<SequenceEvent[]>;
	save(key: string, events: SequenceEvent[]): Promise<void>;
}

export class MemoryWindowStore implements WindowStore {
	private readonly windows = new Map<string, { at: number; events: SequenceEvent[] }>();
	constructor(private readonly maxKeys = 10_000) {}

	async load(key: string) {
		const hit = this.windows.get(key);
		if (!hit || Date.now() - hit.at > TTL_MS) return [];
		return hit.events.map((e) => ({ ...e }));
	}

	async save(key: string, events: SequenceEvent[]) {
		if (this.windows.size >= this.maxKeys && !this.windows.has(key)) {
			const oldest = this.windows.keys().next();
			if (!oldest.done) this.windows.delete(oldest.value);
		}
		this.windows.delete(key);
		this.windows.set(key, { at: Date.now(), events: events.map((e) => ({ ...e })) });
	}
}

export class RedisWindowStore implements WindowStore {
	constructor(private readonly redis: Redis) {}

	async load(key: string) {
		const raw = await this.redis.get(PREFIX + key);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? (parsed as SequenceEvent[]) : [];
	}

	async save(key: string, events: SequenceEvent[]) {
		await this.redis.set(PREFIX + key, JSON.stringify(events), "PX", TTL_MS);
	}
}

let shared: WindowStore | undefined;

export function getWindowStore(): WindowStore {
	if (shared) return shared;
	const url = process.env.REDIS_URL;
	if (!url) {
		shared = new MemoryWindowStore();
		return shared;
	}
	const redis = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false });
	redis.on("error", () => undefined);
	shared = new RedisWindowStore(redis);
	return shared;
}

/** For tests. */
export function setWindowStore(store: WindowStore | undefined) {
	shared = store;
}

const SESSION = /^[A-Za-z0-9_.:-]{1,128}$/;

/** The MCP session the client named, or the agent itself when it named none. */
export function gatewaySessionId(agentId: string, header: string | null | undefined): string {
	const value = (header || "").trim();
	return SESSION.test(value) ? `${agentId}:${value}` : agentId;
}

export type GatewayCall = {
	tenantId: string;
	agentId: string;
	agentName: string;
	sessionId: string;
	tool: string;
	/** The service slug of an MCP or API tool; empty for Shield360's own contexts and documents. */
	server: string;
	args: Record<string, unknown>;
	/** Prompt injection was found in the arguments. */
	injection: boolean;
};

export type GatewayDecision = {
	action: "pass" | "warn" | "block";
	violations: Violation[];
	eventId: string;
	reason?: string;
};

const PASS: GatewayDecision = { action: "pass", violations: [], eventId: "" };

const windowKey = (c: Pick<GatewayCall, "tenantId" | "agentId" | "sessionId">) => `${c.tenantId}:${c.agentId}:${c.sessionId}`;

async function keyAndCapture(tenantId: string) {
	const [key, policy] = await Promise.all([getGuardFingerprintKey(tenantId).catch(() => ""), getCollectorPolicy(tenantId).catch(() => null)]);
	return { key: key || "", fullCapture: (policy?.contentCapture || "full") === "full" };
}

/**
 * Evaluates the enabled policies with this call last, records what holds,
 * and says whether the call may go ahead. Fails open: a policy store or a
 * window that cannot be read lets the call through.
 */
export async function checkGatewaySequence(call: GatewayCall, now = new Date()): Promise<GatewayDecision> {
	let settings;
	try {
		settings = await runtimePolicies(call.tenantId);
	} catch {
		return PASS;
	}
	if (!settings.policies.length) return PASS;
	const store = getWindowStore();
	const key = windowKey(call);
	let window: SequenceEvent[] = [];
	try {
		window = await store.load(key);
	} catch (err) {
		consoleLog(`sequence window unavailable: ${err instanceof Error ? err.name : "error"}`);
	}
	const { key: fingerprintKey, fullCapture } = await keyAndCapture(call.tenantId);
	const eventId = `g${randomBytes(8).toString("hex")}`;
	const event = classify(
		{ id: eventId, ts: now.getTime(), kind: "tool", tool: call.tool, server: call.server || undefined, args: call.args, injection: call.injection },
		{ fingerprintKey, allowedDomains: settings.allowedDomains }
	);
	event.outcome = "pending";
	const evaluated = window.concat(event).slice(-WINDOW_SIZE);
	const violations = checkWindow(settings.policies, evaluated, { userTurns: false, results: true });
	const blocked = violations.some((v) => v.policy.mode === "block");
	event.outcome = blocked ? "blocked" : "pending";

	const stored = { ...event };
	delete stored.args;
	try {
		await store.save(key, window.concat(stored).slice(-WINDOW_SIZE));
	} catch (err) {
		consoleLog(`sequence window not saved: ${err instanceof Error ? err.name : "error"}`);
	}

	if (violations.length) {
		const inputs: ViolationInput[] = violations.map((v) => ({
			eventId: violationId(v.policy.id, call.sessionId, eventId),
			origin: "gateway",
			client: "mcp-gateway",
			policy: { id: v.policy.id, name: v.policy.name, severity: v.policy.severity },
			mode: v.policy.mode,
			action: blocked && v.policy.mode === "block" ? "block" : "warn",
			enforceable: true,
			message: v.match.message,
			triggerTool: call.tool,
			sessionId: call.sessionId,
			agentId: call.agentId,
			agentName: call.agentName,
			matched: matchedEvents(evaluated, v.match, fullCapture),
			occurredAt: now,
		}));
		await recordViolations(call.tenantId, inputs, GATEWAY_COLLECTOR_ID);
	}
	if (blocked) {
		const first = violations.find((v) => v.policy.mode === "block") as Violation;
		return { action: "block", violations, eventId, reason: getMessage().GATEWAY_SEQUENCE_BLOCKED(first.policy.name, first.match.message) };
	}
	return { action: violations.length ? "warn" : "pass", violations, eventId };
}

/** Adds a call's result to the window: its keyed fingerprints and whether it carried injection. */
export async function recordGatewayResult(
	call: Pick<GatewayCall, "tenantId" | "agentId" | "sessionId">,
	eventId: string,
	resultText: string,
	isError: boolean,
	injection: boolean
): Promise<void> {
	if (!eventId) return;
	try {
		const store = getWindowStore();
		const key = windowKey(call);
		const window = await store.load(key);
		const event = window.find((e) => e.id === eventId);
		if (!event) return;
		const { key: fingerprintKey } = await keyAndCapture(call.tenantId);
		event.outcome = isError ? "error" : "ok";
		event.result_prints = fingerprints([resultText], fingerprintKey);
		event.injection = event.injection === true || injection;
		await store.save(key, window);
	} catch (err) {
		consoleLog(`sequence window not updated: ${err instanceof Error ? err.name : "error"}`);
	}
}
