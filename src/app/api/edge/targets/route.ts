import { availableEdgeTargets } from "@/lib/platform/edge/edge-dist";

export const dynamic = "force-dynamic";

// GET /api/edge/targets — the platforms this deployment serves a Shield360
// Edge binary for, with the version and sha256 the installers check. Public:
// the binaries hold no credential (see lib/platform/edge/edge-dist.ts).

export async function GET() {
	return Response.json(
		availableEdgeTargets().map((target) => ({
			os: target.os,
			arch: target.arch,
			file: target.file,
			label: target.label,
			size: target.size,
			url: `/api/edge/download/${target.file}`,
			...(target.version ? { version: target.version } : {}),
			...(target.sha256 ? { sha256: target.sha256 } : {}),
		})),
		{ headers: { "Cache-Control": "no-store" } }
	);
}
