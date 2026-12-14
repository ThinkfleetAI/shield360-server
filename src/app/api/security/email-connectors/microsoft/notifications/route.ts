import { validationTokenOf } from "@/lib/security/email-safety/connectors/microsoft";
import { handleGraphNotifications, isGraphBatch } from "@/lib/security/email-safety/connectors/webhooks";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — Microsoft Graph change and lifecycle
// notifications for the Microsoft 365 connector. No session: Graph calls it.
//   - Validation (on subscription create/renew): ?validationToken=… is echoed
//     as text/plain within Graph's ten seconds, and nothing else is done.
//   - Notifications: each item must carry the connector's clientState
//     (compared in constant time against the sealed secret) and its tenant;
//     only message ids are queued (webhooks.ts). Malformed JSON or a body
//     that is not a notification batch is a 400; otherwise 202.

const TEXT = { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };

export async function POST(request: Request) {
	const token = validationTokenOf(new URL(request.url));
	if (token !== null) {
		if (!token) return new Response("", { status: 400, headers: TEXT });
		return new Response(token, { status: 200, headers: TEXT });
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return new Response("", { status: 400, headers: TEXT });
	}
	if (!isGraphBatch(body)) return new Response("", { status: 400, headers: TEXT });
	await handleGraphNotifications(body);
	return new Response("", { status: 202, headers: TEXT });
}
