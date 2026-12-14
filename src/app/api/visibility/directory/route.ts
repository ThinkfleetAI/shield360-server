import { withRouteAccess } from "@/lib/access/route-access";
import { directoryForComputer, directoryForPerson } from "@/lib/platform/identity/read";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/directory { userName } | { hostName } — what the
// organisation's directory and security tools say about one person or computer.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as { userName?: unknown; hostName?: unknown };
	const userName = typeof body.userName === "string" ? body.userName.slice(0, 200) : "";
	const hostName = typeof body.hostName === "string" ? body.hostName.slice(0, 255) : "";
	if (!userName && !hostName) return Response.json({ err: "Name a person or a computer." }, { status: 400 });
	try {
		const data = userName ? await directoryForPerson(context.tenantId!, userName) : await directoryForComputer(context.tenantId!, hostName);
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("metrics.read", POSTHandler, { requireDbConfig: true });
