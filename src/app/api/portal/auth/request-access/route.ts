import { refuseOutsidePortal } from "@/lib/portal/access";
import { parseAccessRequest, submitAccessRequest } from "@/lib/portal/access-requests";
import { portalError, portalJson, readJsonObject } from "@/lib/portal/http";
import { requestIp } from "@/lib/portal/sign-in";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/auth/request-access
// { name, email, company, message?, website? }. Public: anyone on the portal
// host may ask for access. The answer is the same whether the request was
// stored, caught by the honeypot (website), rate limited, or a repeat; only a
// malformed body or field gets a 400. No account is ever created here.

const RECEIVED = { data: { received: true } };

export async function POST(request: Request) {
	const refused = refuseOutsidePortal(request);
	if (refused) return refused;
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseAccessRequest(body);
	if (error || !input) return portalError(error as string, 400);
	if (input !== "honeypot") await submitAccessRequest(input, requestIp(request)).catch(() => undefined);
	return portalJson(RECEIVED);
}
