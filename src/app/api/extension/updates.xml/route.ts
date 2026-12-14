import { EXTENSION_CRX, readExtensionRelease } from "@/lib/platform/extension/dist";
import { EXTENSION_DOWNLOAD_PATH, extensionBaseUrl } from "@/lib/platform/extension/base-url";
import { updateManifestXml } from "@/lib/platform/extension/mdm-config";

export const dynamic = "force-dynamic";

// GET /api/extension/updates.xml
//
// The update manifest (Google Update protocol) named as update_url in the
// ExtensionSettings policy. Chrome and Edge fetch it in the background with no
// cookies, so it is public. It says only which version of the extension this
// deployment serves and where to download it; nothing in it is a secret.
//
// The download link is built from the configured public address, not the Host
// header, whenever one is configured (see lib/platform/extension/base-url.ts).

function xml(body: string) {
	return new Response(body, {
		status: 200,
		headers: {
			"Content-Type": "application/xml; charset=utf-8",
			"Cache-Control": "public, max-age=300",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

export async function GET(request: Request) {
	const release = readExtensionRelease();
	const base = extensionBaseUrl(request);
	if (!release || !release.signed || !release.id || !base) {
		return xml(updateManifestXml({ id: release?.id ?? null, noupdate: true }));
	}
	return xml(
		updateManifestXml({
			id: release.id,
			version: release.version,
			codebase: `${base}${EXTENSION_DOWNLOAD_PATH}/${EXTENSION_CRX}`,
		})
	);
}
