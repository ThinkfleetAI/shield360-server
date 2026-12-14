import { setPricingForSpanId } from "@/lib/platform/pricing";
import asaw from "@/utils/asaw";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

async function handlePost(
	request: Request,
	{ params }: { params: { spanId: string } }
) {
	const { spanId } = params;
	const url = new URL(request.url);
	const [err, res] = await asaw(
		setPricingForSpanId(spanId, {
			environment: url.searchParams.get("environment") || undefined,
			traceId: url.searchParams.get("traceId") || undefined,
		})
	);

	if (err) {
		return Response.json({ success: false, err: err.message || String(err) }, { status: 400 });
	}

	return Response.json(res);
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
// SHIELD: security — a member of an organisation with pricing access only.
export const POST = withResolvedParams(withRouteAccess("pricing.read", withDemoReadOnly(handlePost)));
