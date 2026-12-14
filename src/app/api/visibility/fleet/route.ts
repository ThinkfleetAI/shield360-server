import { withRouteAccess } from "@/lib/access/route-access";
import { listCollectorDevices } from "@/lib/platform/collector/enrollment";
import { getCollectorActivity, parseWindow } from "@/lib/platform/collector/queries";
import { collectorRequestContext, collectorReadError } from "@/lib/platform/collector/read-context";
import { requireCollectorSession } from "@/lib/platform/collector/session";

export const dynamic = "force-dynamic";

// POST /api/visibility/fleet
//
// Enrolled machines with what each reported in the window. Enrollment is the
// authoritative list — a machine that has never reported still belongs on it,
// and that gap is the point of the screen.

async function POSTHandler(request: Request) {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	const devices = await listCollectorDevices(session.databaseConfigId);
	let activity: Awaited<ReturnType<typeof getCollectorActivity>> = [];
	try {
		activity = await getCollectorActivity(window, session.databaseConfigId);
	} catch (err) {
		const response = collectorReadError(err);
		// A deployment with no collector tables yet still lists its machines.
		if (response.status !== 200) return response;
	}

	const byCollector = new Map(activity.map((row) => [row.collector_id, row]));
	const rows = devices.map((device) => {
		const reported = byCollector.get(device.id);
		return {
			id: device.id,
			hostname: device.hostname,
			username: device.username,
			osType: device.osType,
			arch: device.arch,
			collectorVersion: reported?.collector_version || device.collectorVersion,
			// SHIELD: machine (the collector), browser (the browser extension) or proxy (the AI proxy).
			kind: device.kind,
			enrolledAt: device.enrolledAt,
			lastSeenAt: device.lastSeenAt,
			revokedAt: device.revokedAt,
			installKeyName: device.installKeyName,
			responses: reported?.responses ?? 0,
			outputTokens: reported?.output_tokens ?? 0,
		};
	});

	// Collector ids that reported but are no longer enrolled (revoked and
	// deleted, or data from a previous enrollment) are surfaced, not hidden.
	const unknown = activity
		.filter((row) => row.collector_id && !devices.some((d) => d.id === row.collector_id))
		.map((row) => ({
			id: row.collector_id,
			hostname: row.host_name,
			username: row.user_name,
			osType: row.os_type,
			arch: "",
			collectorVersion: row.collector_version,
			// Not enrolled, so what it was is not known.
			kind: null,
			enrolledAt: null,
			lastSeenAt: row.last_report,
			revokedAt: null,
			installKeyName: null,
			responses: row.responses,
			outputTokens: row.output_tokens,
		}));

	return Response.json({ data: [...rows, ...unknown] });
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
