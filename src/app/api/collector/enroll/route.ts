import getMessage from "@/constants/messages";
import { refuseEnrolmentWhenLicenseReadOnly, refuseEnrolmentOverCollectorLimit } from "@/lib/licensing/enforcement";
import { enrollCollector, parseEnrollInput } from "@/lib/platform/collector/enrollment";
import { extensionPreflight, withExtensionCors } from "@/lib/platform/collector/extension-cors";

// POST /api/collector/enroll
//
// Called by `shield360 collector enroll` with the organisation's install key.
// No session: the install key is the credential. Returns this machine's own
// collector token, shown once.
//
// SHIELD: the browser extension enrols here too, with `kind: "browser"`, from
// its own origin (see extension-cors.ts). The AI proxy (`shield360 proxy
// serve`) enrols with `kind: "proxy"`.

async function POSTHandler(request: Request) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.COLLECTOR_ENROLL_MALFORMED }, { status: 400 });
	}
	const input = parseEnrollInput(body);
	if (!input) {
		return Response.json({ err: m.COLLECTOR_ENROLL_MALFORMED }, { status: 400 });
	}

	// SHIELD: a self-hosted deployment whose licence has lapsed enrols nothing
	// new; machines already enrolled keep reporting.
	const unlicensed = await refuseEnrolmentWhenLicenseReadOnly();
	if (unlicensed) return unlicensed;
	// SHIELD: licensing — the licence's machine collector limit.
	const overCollectorLimit = await refuseEnrolmentOverCollectorLimit(input.kind ?? "machine");
	if (overCollectorLimit) return overCollectorLimit;

	const result = await enrollCollector(input);
	if (!result.ok) {
		// SHIELD: plans — the hosted plan's device limit.
		if (result.reason === "limit") {
			return Response.json(
				{ err: m.PLAN_LIMIT_REACHED("devices", result.allowed), upgrade: true, limit: "devices", allowed: result.allowed },
				{ status: 402 }
			);
		}
		const err =
			result.reason === "revoked"
				? m.COLLECTOR_ENROLL_REVOKED_KEY
				: result.reason === "expired"
					? m.COLLECTOR_ENROLL_EXPIRED_KEY
					: m.COLLECTOR_ENROLL_INVALID_KEY;
		return Response.json({ err }, { status: 401 });
	}
	return Response.json({ collectorId: result.collectorId, token: result.token });
}

export const POST = withExtensionCors(POSTHandler);

export function OPTIONS(request: Request) {
	return extensionPreflight(request);
}
