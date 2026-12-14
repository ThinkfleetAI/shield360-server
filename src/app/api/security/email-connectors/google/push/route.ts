import { googlePushAuth } from "@/lib/security/email-safety/connectors/config";
import { parsePushBody, PushAuthError, verifyPushToken } from "@/lib/security/email-safety/connectors/pubsub-auth";
import { handleGmailPush } from "@/lib/security/email-safety/connectors/webhooks";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — Pub/Sub push for the Google Workspace connector.
// No session: Google's push subscription calls it with an OIDC token signed
// for the configured service account and audience, verified before the body
// is read (pubsub-auth.ts). Then only the mailbox and history id are read and
// a history read is queued for that mailbox. 401 without a valid token, 503
// when push is not configured here, 400 for a body that is not a Gmail
// notification, 204 otherwise (also for a mailbox no connector watches, so
// Pub/Sub does not redeliver it).

export async function POST(request: Request) {
	const config = googlePushAuth();
	if (!config) return new Response(null, { status: 503 });
	try {
		await verifyPushToken(request.headers.get("authorization"), config);
	} catch (e) {
		if (e instanceof PushAuthError) return new Response(null, { status: 401 });
		return new Response(null, { status: 503 });
	}
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return new Response(null, { status: 400 });
	}
	const note = parsePushBody(body);
	if (!note) return new Response(null, { status: 400 });
	await handleGmailPush(note);
	return new Response(null, { status: 204 });
}
