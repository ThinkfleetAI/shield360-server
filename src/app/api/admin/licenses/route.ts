import getMessage from "@/constants/messages";
import { resolveActor, writeAuditEvent } from "@/lib/audit/record";
import { withAudit } from "@/lib/audit/route";
import { issueLicense, parseIssueRequest, signingKeyStatus, SigningKeyError } from "@/lib/licensing/issue";
import { listIssuedLicenses, recordIssuedLicense } from "@/lib/licensing/issued";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";

export const dynamic = "force-dynamic";

// SHIELD: licensing — the hosted SaaS's licence issuer (Settings → Super admin
// → Licences).
//
// GET  /api/admin/licenses — every licence issued, without licence strings,
//      and whether a signing key is configured (never the key).
// POST /api/admin/licenses — sign a base or add-on licence; answers the record
//      and the licence string, once.
//
// Cloud edition only, platform administrators only (lib/licensing/issuer-access.ts).
// The licence string is never logged and never written to the audit log: the
// record names its licence id, customer, modules and expiry.

export async function GET() {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	try {
		const licenses = await listIssuedLicenses();
		return Response.json({ data: { licenses, signing: signingKeyStatus() } }, { headers: ISSUER_NO_STORE });
	} catch {
		return Response.json({ err: getMessage().LICENSE_ISSUER_LOAD_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
}

async function handlePost(request: Request) {
	const m = getMessage();
	const [refused, user] = await admitLicenseIssuer();
	if (refused) return refused;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.LICENSE_ISSUER_INVALID_JSON }, { status: 400, headers: ISSUER_NO_STORE });
	}
	const [error, input] = parseIssueRequest(body);
	if (error || !input) return Response.json({ err: error }, { status: 400, headers: ISSUER_NO_STORE });

	let issued: ReturnType<typeof issueLicense>;
	try {
		issued = issueLicense(input);
	} catch (err) {
		if (err instanceof SigningKeyError) {
			return Response.json({ err: err.message, problem: err.problem }, { status: 503, headers: ISSUER_NO_STORE });
		}
		return Response.json({ err: m.LICENSE_ISSUER_SIGN_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}

	let license;
	try {
		license = await recordIssuedLicense(input, issued.payload, issued.token, user.id);
	} catch {
		// Not recorded, so not handed out: a licence nobody can find again is not issued.
		return Response.json({ err: m.LICENSE_ISSUER_SAVE_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}

	const actor = await resolveActor(request).catch(() => null);
	if (actor) {
		await writeAuditEvent(
			{
				category: "change",
				action: "license.issue",
				outcome: "success",
				targetType: "issued_license",
				targetId: license.licenseId,
				metadata: {
					source: "platform_admin",
					kind: license.kind,
					trial: license.trial,
					customer: license.customerName,
					customerId: license.customerId,
					seats: license.seats,
					modules: license.modules ? license.modules.map((entry) => entry.id) : "all",
					notBefore: license.notBefore,
					expiresAt: license.expiresAt,
					deploymentId: license.deploymentId,
					kid: license.kid,
				},
			},
			actor,
			request
		).catch(() => undefined);
	}

	return Response.json({ data: { license, token: issued.token } }, { status: 201, headers: ISSUER_NO_STORE });
}

export const POST = withAudit(handlePost);
