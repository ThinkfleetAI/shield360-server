import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { agentScope } from "@/lib/licensing/agent-scope";
import { buildPackClaims, findPack, packModule, parsePackRequest, signPack } from "@/lib/licensing/packs";

export const dynamic = "force-dynamic";

// SHIELD: open-core agents — GET /api/collector/device/packs?names=a,b@1:
// signed detection packs (lib/licensing/packs.ts) for the enrolled device
// whose collector token is sent. Each pack is served only when the device's
// organisation holds the module its feature needs; the others are listed as
// denied (not entitled) or unknown (no such pack or version), never as an
// error, so one refusal does not stop the rest. With the ETag it holds in
// If-None-Match the answer is 304 while nothing it asked for changed.
//
//   200 { packs: [{ name, version, sequence, jws }], denied, unknown }
//   400 names missing or malformed · 401 no or unknown token · 404 not
//   offered here (self-hosted) or no organisation · 503 no signing key, or
//   the modules could not be read

const MAX_TAG = 256;

export async function GET(request: Request) {
	const m = getMessage();
	const collector = await authenticateCollector(request.headers.get(COLLECTOR_TOKEN_HEADER));
	if (!collector) return Response.json({ err: m.COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	const requests = parsePackRequest(new URL(request.url).searchParams.get("names"));
	if (!requests) return Response.json({ err: m.AGENT_PACKS_INVALID_NAMES }, { status: 400 });
	const [refused, scope] = await agentScope(collector);
	if (refused) return refused;

	const held = new Set(scope.modules);
	const found: { name: string; version: NonNullable<ReturnType<typeof findPack>>["version"] }[] = [];
	const denied: string[] = [];
	const unknown: string[] = [];
	for (const req of requests) {
		const pack = findPack(req);
		const label = req.version ? `${req.name}@${req.version}` : req.name;
		if (!pack) {
			unknown.push(label);
			continue;
		}
		const needed = packModule(req.name);
		if (!needed || !held.has(needed)) {
			denied.push(label);
			continue;
		}
		found.push({ name: req.name, version: pack.version });
	}

	// What was asked and what would be served: the same answer while no pack
	// version, entitlement or organisation changes.
	const identity = JSON.stringify([scope.organisationId, found.map((f) => [f.name, f.version.version, f.version.sequence, f.version.sha256]), denied, unknown]);
	const etag = `"${createHash("sha256").update(identity).digest("hex").slice(0, 32)}"`;
	const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
	const inm = request.headers.get("if-none-match");
	if (inm && inm.length <= MAX_TAG && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
		return new Response(null, { status: 304, headers });
	}

	const now = new Date();
	const packs = found.map(({ name, version }) => ({
		name,
		version: version.version,
		sequence: version.sequence,
		jws: signPack(buildPackClaims(name, version, scope.organisationId, now), scope.signing.kid, scope.signing.key),
	}));
	return Response.json({ packs, denied, unknown }, { headers });
}
