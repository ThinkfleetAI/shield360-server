import getMessage from "@/constants/messages";
import { refuseEnrolmentWhenLicenseReadOnly } from "@/lib/licensing/enforcement";
import { parseConnectInput, redeemConnectCode } from "@/lib/platform/collector/connect-code";
import { extensionPreflight, withExtensionCors } from "@/lib/platform/collector/extension-cors";
import { getLimiter } from "@/lib/ratelimit/limiter";

// POST /api/collector/connect
//
// SHIELD: the browser extension, installed by hand, redeems a connection code
// here for its own collector token. No session: the code is the credential.
// Everything after this is the same as a browser enrolled with the install
// key (/api/collector/enroll).
//
// Nobody is identified until a code is redeemed, so the limit is one
// allowance across the platform. It exists to make guessing pointless, not to
// ration real use: 50-bit codes that live ten minutes cannot be found at this
// rate, and no organisation connects browsers this fast by hand.

const ATTEMPTS_PER_MINUTE = 600;

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.COLLECTOR_CONNECT_MALFORMED }, { status: 400 });
	}
	const input = parseConnectInput(body);
	if (!input) return Response.json({ err: m.COLLECTOR_CONNECT_MALFORMED }, { status: 400 });

	const limit = await getLimiter().consume("collector.connect", ATTEMPTS_PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: m.COLLECTOR_CONNECT_BUSY },
			{ status: 429, headers: { "retry-after": String(Math.ceil(limit.resetMs / 1000)) } }
		);
	}

	// A self-hosted deployment whose licence has lapsed connects nothing new.
	const unlicensed = await refuseEnrolmentWhenLicenseReadOnly();
	if (unlicensed) return unlicensed;

	const result = await redeemConnectCode(input);
	if (!result.ok) {
		// SHIELD: plans — the hosted plan's device limit.
		if (result.reason === "limit") {
			return Response.json(
				{ err: m.PLAN_LIMIT_REACHED("devices", result.allowed), upgrade: true, limit: "devices", allowed: result.allowed },
				{ status: 402 }
			);
		}
		const err =
			result.reason === "expired"
				? m.COLLECTOR_CONNECT_EXPIRED
				: result.reason === "used"
					? m.COLLECTOR_CONNECT_USED
					: result.reason === "closed"
						? m.COLLECTOR_CONNECT_CLOSED
						: m.COLLECTOR_CONNECT_INVALID;
		return Response.json({ err }, { status: 401 });
	}
	return Response.json({ collectorId: result.collectorId, token: result.token });
}

export const POST = withExtensionCors(POSTHandler);

export function OPTIONS(request: Request) {
	return extensionPreflight(request);
}
