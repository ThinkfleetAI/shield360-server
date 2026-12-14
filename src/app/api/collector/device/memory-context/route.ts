import getMessage from "@/constants/messages";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
} from "@/lib/platform/collector/enrollment";
import {
	auditDelivery,
	buildDeliveryAnswer,
	deliveryConnectorsFor,
	MEMORY_CONTEXT_MAX_BODY_BYTES,
	MEMORY_CONTEXT_TTL_SECONDS,
	parseMemoryContextRequest,
	verifiedMemoryPerson,
} from "@/lib/platform/collector/memory-context";
import { getLimiter } from "@/lib/ratelimit/limiter";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// POST /api/collector/device/memory-context — the memory a machine's coding
// agents get at session start, for the workspaces they recently worked in. Called by the collector with its own token; the
// hooks only ever read the collector's cache. See
// lib/platform/collector/memory-context.ts for the rules (opt-in, whose
// memory, scanning, audit).
//
// The collector treats any failure as "keep what is cached until it
// expires"; `enabled: false` means "clear it".

const OFF = { enabled: false, ttlSeconds: MEMORY_CONTEXT_TTL_SECONDS, contexts: [] };

/**
 * Per machine, across every pod. The collector asks every 30 minutes (and
 * once shortly after it starts, and on each scheduled run); this leaves room
 * for restarts while stopping one machine from keeping vendor calls busy.
 */
const PER_HOUR = Number(process.env.SHIELD360_MEMORY_CONTEXT_PER_HOUR) || 12;
const HOUR_MS = 60 * 60 * 1000;

export async function POST(request: Request) {
	const messages = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) {
		return Response.json({ err: messages.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	}
	// Browsers and proxies have no coding agents and no person to answer for.
	if (collector.kind !== "machine") {
		return Response.json(OFF);
	}
	// After authenticating, so the limit belongs to a machine.
	const limit = await getLimiter().consume(`memory:context:${collector.id}`, PER_HOUR, HOUR_MS);
	if (!limit.allowed) {
		return Response.json(
			{ err: messages.MEMORY_CONTEXT_RATE_LIMITED },
			{ status: 429, headers: { "Retry-After": String(Math.ceil(limit.resetMs / 1000)) } }
		);
	}
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > MEMORY_CONTEXT_MAX_BODY_BYTES) {
		return Response.json({ err: messages.MEMORY_CONTEXT_TOO_LARGE }, { status: 413 });
	}
	const [readErr, text] = await asaw(request.text());
	if (readErr || typeof text !== "string") {
		return Response.json({ err: messages.MEMORY_CONTEXT_INVALID_REQUEST }, { status: 400 });
	}
	if (Buffer.byteLength(text, "utf8") > MEMORY_CONTEXT_MAX_BODY_BYTES) {
		return Response.json({ err: messages.MEMORY_CONTEXT_TOO_LARGE }, { status: 413 });
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return Response.json({ err: messages.MEMORY_CONTEXT_INVALID_REQUEST }, { status: 400 });
	}
	const body = parseMemoryContextRequest(raw);
	if (!body) {
		return Response.json({ err: messages.MEMORY_CONTEXT_INVALID_REQUEST }, { status: 400 });
	}

	const [connErr, connectors] = await asaw(deliveryConnectorsFor(collector.databaseConfigId));
	if (connErr) {
		return Response.json({ err: messages.OPERATION_FAILED }, { status: 500 });
	}
	if (!connectors?.length) {
		return Response.json(OFF);
	}

	// Per-person memory only for a verified person — never `body.user`, which
	// is whatever the machine says. See verifiedMemoryPerson.
	const [, person] = await asaw(verifiedMemoryPerson(collector));

	const [buildErr, answer] = await asaw(buildDeliveryAnswer(connectors, body.workspaces, person || undefined));
	if (buildErr || !answer) {
		return Response.json({ err: messages.OPERATION_FAILED }, { status: 500 });
	}
	await auditDelivery(collector, person, connectors, answer);
	return Response.json(answer);
}
