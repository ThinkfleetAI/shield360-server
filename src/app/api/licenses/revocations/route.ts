import getMessage from "@/constants/messages";
import { isCloudEdition } from "@/lib/edition";
import { currentRevocationList } from "@/lib/licensing/revocation-list";

export const dynamic = "force-dynamic";

// SHIELD: licensing — GET /api/licenses/revocations: the signed licence
// revocation list (S360R1…), as plain text. Public: no session is read and
// nothing is needed to fetch it. It holds licence ids only, never a customer
// name or a licence. Release builds bake it into self-hosted images, and
// installs that set SHIELD360_LICENSE_REVOCATION_URL fetch it once a day.
// Cloud edition only; elsewhere 404.

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
	const m = getMessage();
	if (!isCloudEdition()) return Response.json({ err: m.LICENSE_ISSUER_NOT_AVAILABLE }, { status: 404, headers: NO_STORE });
	let outcome: Awaited<ReturnType<typeof currentRevocationList>>;
	try {
		outcome = await currentRevocationList();
	} catch {
		return Response.json({ err: m.LICENSE_ISSUER_SIGNED_LIST_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
	if (!outcome.ok) return Response.json({ err: m.LICENSE_ISSUER_SIGNED_LIST_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	const { list } = outcome;
	const etag = `"s360r-${list.sequence}"`;
	const headers = {
		"Cache-Control": "public, max-age=300, stale-while-revalidate=3600",
		ETag: etag,
		"X-Content-Type-Options": "nosniff",
	};
	if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
	return new Response(`${list.token}\n`, { status: 200, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
}
