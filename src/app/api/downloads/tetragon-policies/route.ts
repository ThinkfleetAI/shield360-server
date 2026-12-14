import getMessage from "@/constants/messages";
import {
	findTetragonPolicy,
	tetragonPolicyBundle,
	tetragonPolicyEtag,
} from "@/lib/platform/runtime-security/tetragon-policies";

// GET /api/downloads/tetragon-policies[?policy=<name>[,<name>]]
//
// SHIELD: runtime security — Shield360's baseline Tetragon TracingPolicies as
// one multi-document YAML stream, for
//
//   kubectl apply -f https://app.shield360.ai/api/downloads/tetragon-policies
//
// Public and cacheable: the same static text for everyone, with no account
// data and no credential, embedded at build time. `policy` picks some of them
// by their metadata.name; an unknown name is a 400, never an empty apply.

const MAX_POLICY_PARAM = 256;

export async function GET(request: Request) {
	let names: string[] | undefined;
	const param = new URL(request.url).searchParams.get("policy");
	if (param !== null) {
		const requested = param.length <= MAX_POLICY_PARAM ? param.split(",").map((n) => n.trim()).filter(Boolean) : [];
		if (requested.length === 0 || requested.some((n) => !findTetragonPolicy(n))) {
			return Response.json({ err: getMessage().TETRAGON_POLICIES_UNKNOWN }, { status: 400 });
		}
		names = requested;
	}

	const body = tetragonPolicyBundle(names);
	const etag = tetragonPolicyEtag(body);
	const headers = {
		"Content-Type": "application/yaml; charset=utf-8",
		"Content-Disposition": 'inline; filename="shield360-tetragon-policies.yaml"',
		"Cache-Control": "public, max-age=3600",
		ETag: etag,
		"X-Content-Type-Options": "nosniff",
	};
	if (request.headers.get("if-none-match") === etag) {
		return new Response(null, { status: 304, headers });
	}
	return new Response(body, { headers });
}
