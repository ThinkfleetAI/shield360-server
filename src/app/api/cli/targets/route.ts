import { availableCliTargets } from "@/lib/platform/collector/cli-dist";

export const dynamic = "force-dynamic";

// GET /api/cli/targets — the platforms this deployment can serve a CLI binary
// for, so the setup screen only offers downloads that exist.

export async function GET() {
	return Response.json(
		availableCliTargets().map((target) => ({
			os: target.os,
			arch: target.arch,
			file: target.file,
			label: target.label,
			size: target.size,
			installer: Boolean(target.installer),
			signed: Boolean(target.signed),
			url: `/api/cli/download/${target.file}`,
			// What an installed machine compares itself against, and checks
			// its download with (see cli/internal/collector/selfupdate.go).
			...(target.version ? { version: target.version } : {}),
			...(target.sha256 ? { sha256: target.sha256 } : {}),
		}))
	);
}
