import { extensionBaseUrl } from "@/lib/platform/extension/base-url";
import { listProxies } from "@/lib/platform/collector/proxies";
import { hostedProxyInfo } from "@/lib/platform/collector/proxy-keys";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/collector/proxies — the AI proxies connected to the
// current environment, with what each last reported in its heartbeat, and
// the Shield360 address the setup commands should use (the same one the
// browser extension's configuration uses). Read-only; a proxy is revoked
// with DELETE /api/collector/devices/[id], as any device.
//
// SHIELD: `hostedProxy` is Shield360's hosted proxy ({ url, region }) where
// this deployment runs one (SHIELD360_HOSTED_PROXY_URL and the service
// secret are set), else null. Read at request time, so one image serves every
// environment.

async function GETHandler(request: Request) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const { proxies, heartbeatsUnavailable } = await listProxies(session.databaseConfigId);
	return Response.json({ baseUrl: extensionBaseUrl(request), proxies, heartbeatsUnavailable, hostedProxy: hostedProxyInfo() });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
