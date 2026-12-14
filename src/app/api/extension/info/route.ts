import {
	EXTENSION_CRX,
	EXTENSION_ZIP,
	extensionSigningProblem,
	fallbackExtensionId,
	readExtensionRelease,
	STORE_LISTING_BASE,
	storeExtensionId,
} from "@/lib/platform/extension/dist";
import { EXTENSION_DOWNLOAD_PATH, extensionBaseUrl } from "@/lib/platform/extension/base-url";
import { updateManifestUrl } from "@/lib/platform/extension/mdm-config";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// GET /api/extension/info — what the setup screen needs to build device
// policy for the browser extension: whether this deployment serves it, its ID
// and version, whether it is signed, and the update and download addresses.
// Signed-in administrators only; the two routes it points to are public.

async function GETHandler(request: Request) {
	const release = readExtensionRelease();
	const baseUrl = extensionBaseUrl(request);
	// SHIELD: the Chrome Web Store listing, when there is one.
	const storeId = storeExtensionId();
	return Response.json({
		storeId,
		storeUrl: storeId ? `${STORE_LISTING_BASE}/${storeId}` : null,
		available: Boolean(release),
		signed: Boolean(release?.signed),
		// SHIELD: why a force-install from this server would fail, or null.
		signingProblem: extensionSigningProblem(),
		id: release ? release.id : fallbackExtensionId(),
		version: release?.version ?? null,
		baseUrl,
		updateUrl: baseUrl ? updateManifestUrl(baseUrl) : null,
		...(release?.signed ? { downloadCrx: `${EXTENSION_DOWNLOAD_PATH}/${EXTENSION_CRX}` } : {}),
		...(release?.files.zip ? { downloadZip: `${EXTENSION_DOWNLOAD_PATH}/${EXTENSION_ZIP}` } : {}),
	});
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
