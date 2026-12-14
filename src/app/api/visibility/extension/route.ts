import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext } from "@/lib/platform/collector/read-context";
import { isValidBrowserHost } from "@/lib/platform/collector/browser-device";
import {
	extensionDecisions,
	extensionPolicyFor,
	findExtensionDevice,
	type ExtensionDeviceReport,
} from "@/lib/platform/collector/extension-device";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/visibility/extension — { host: "browser:<id>", timeLimit }
//
// One browser extension, for the Computer page: its enrolment and check-ins,
// the enforcement it is handed, and the guard decisions it sent in the range.
// Read as the caller's current environment only: a device enrolled in any
// other environment is not found. The device's token hash is never read.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const tenantId = context.tenantId!;
	const host = (context.body as { host?: unknown } | null)?.host;
	if (!isValidBrowserHost(host)) return Response.json({ err: m.EXTENSION_DEVICE_INVALID_HOST }, { status: 400 });
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	try {
		const device = await findExtensionDevice(tenantId, host);
		if (!device) return Response.json({ err: m.EXTENSION_DEVICE_NOT_FOUND }, { status: 404 });
		// Each part may fail on its own; the page shows what it has.
		const [policy, decisions] = await Promise.all([
			extensionPolicyFor(tenantId).catch((err: unknown) => {
				consoleLog(`Extension policy not read: ${err instanceof Error ? err.message : String(err)}`);
				return null;
			}),
			extensionDecisions(tenantId, host, window).catch((err: unknown) => {
				consoleLog(`Extension decisions not read: ${err instanceof Error ? err.message : String(err)}`);
				return null;
			}),
		]);
		const data: ExtensionDeviceReport = { device, policy, decisions };
		return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Extension device read failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

// The same permission as the rest of the Computer page.
export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
