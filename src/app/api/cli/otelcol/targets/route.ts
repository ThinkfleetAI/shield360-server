import { availableOtelcolTargets } from "@/lib/platform/collector/otelcol-dist";

export const dynamic = "force-dynamic";

// SHIELD: one-line server install — GET /api/cli/otelcol/targets: the server
// platforms this deployment serves the collector for, with the version and the
// sha256 the CLI checks. Public, like /api/cli/targets: no credential inside.

export async function GET() {
	return Response.json(
		availableOtelcolTargets().map((target) => ({
			os: target.os,
			arch: target.arch,
			file: target.file,
			label: target.label,
			size: target.size,
			url: `/api/cli/otelcol/download/${target.file}`,
			...(target.version ? { version: target.version } : {}),
			...(target.sha256 ? { sha256: target.sha256 } : {}),
		})),
		{ headers: { "Cache-Control": "no-store" } }
	);
}
