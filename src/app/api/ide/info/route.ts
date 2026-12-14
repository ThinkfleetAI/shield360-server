import { IDE_DOWNLOAD_PATH, IDE_VSIX, readIdeRelease } from "@/lib/platform/ide/dist";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/ide/info — whether this deployment serves the VS Code /
// Cursor / Windsurf extension, its version and where to download it. Signed-in
// members of the organization; the download itself is public, like the CLI's.

async function GETHandler() {
	const release = readIdeRelease();
	return Response.json({
		available: Boolean(release),
		version: release?.version ?? null,
		size: release?.size ?? null,
		download: release ? `${IDE_DOWNLOAD_PATH}/${IDE_VSIX}` : null,
	});
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
