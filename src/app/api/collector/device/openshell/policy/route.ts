import getMessage from "@/constants/messages";
import { bundleKey, signBundle } from "@/lib/platform/openshell/bundle";
import { openShellCollectorOf } from "@/lib/platform/openshell/routes";
import { bundlePayload, getOpenShellTarget, translateEnvironment } from "@/lib/platform/openshell/store";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// GET /api/collector/device/openshell/policy
//
// SHIELD: OpenShell enforcement — the signed OpenShell policy bundle for the
// collector's own environment (lib/platform/openshell/bundle.ts). The collector
// token decides the environment; nothing in the request can name another.
//
//   200  { alg, payload, signature }  delivery is on
//   204  delivery is off: the collector changes nothing it delivered before
//   500  the policy could not be read: the collector keeps what it last applied
//
// Only machine collectors are answered. The bundle holds the policy file,
// hashes and version numbers; never a credential.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, collector] = await openShellCollectorOf(request);
	if (denied) return denied;
	const [targetErr, target] = await asaw(getOpenShellTarget(collector.databaseConfigId));
	if (targetErr || !target) return Response.json({ err: m.OPENSHELL_LOAD_FAILED }, { status: 500 });
	if (!target.enabled) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
	const [err, env] = await asaw(translateEnvironment(collector.databaseConfigId));
	if (err || !env) return Response.json({ err: m.OPENSHELL_LOAD_FAILED }, { status: 500 });
	const bundle = signBundle(bundlePayload(collector.databaseConfigId, target, env), bundleKey({ token: collector.token }));
	return Response.json(bundle, { headers: { "cache-control": "no-store" } });
}

export const GET = GETHandler;
