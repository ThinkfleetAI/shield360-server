import {
	acceptsBase316Webhooks,
	SIGNATURE_HEADER,
	verifySignature,
	webhookSecret,
	type Base316Event,
} from "@/lib/base316/webhooks";
import { alreadyHandled, markHandled, processEvent } from "@/lib/base316/webhook-events";
import { registerPlanHandlers } from "@/lib/base316/register-plan-handlers";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/billing/base316/webhook — Base316 subscription and team events.
//
// Not found outside the cloud edition, or when no signing secret is set: a
// self-hosted deployment has no billing to hear from. The signature is checked
// over the raw body before anything in it is read; an unsigned, stale or
// altered delivery is refused without being parsed. A delivery already handled
// (by event id) is acknowledged and not applied again.

export async function POST(request: Request) {
	if (!acceptsBase316Webhooks()) return Response.json({ err: "Not found" }, { status: 404 });

	const payload = await request.text();
	if (!verifySignature(payload, request.headers.get(SIGNATURE_HEADER), webhookSecret() || "")) {
		return Response.json({ err: "Invalid signature" }, { status: 400 });
	}

	let event: Base316Event;
	try {
		event = JSON.parse(payload);
	} catch {
		return Response.json({ err: "Malformed payload" }, { status: 400 });
	}
	if (!event || typeof event !== "object" || typeof event.type !== "string") {
		return Response.json({ err: "Malformed payload" }, { status: 400 });
	}
	const eventId = typeof event.id === "string" ? event.id : undefined;

	if (await alreadyHandled(eventId)) return Response.json({ received: true, action: "duplicate" });

	registerPlanHandlers();
	let outcome;
	try {
		outcome = await processEvent(event);
	} catch (err) {
		// Base316 retries a delivery that is not acknowledged; a lookup that
		// failed should be tried again rather than dropped.
		consoleLog(`Base316 webhook ${eventId ?? ""}: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: "Lookup failed" }, { status: 503 });
	}

	await markHandled(event, outcome);
	return Response.json({ received: true, action: outcome.action }, { status: outcome.status });
}
