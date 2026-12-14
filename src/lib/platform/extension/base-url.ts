import { appBaseUrl } from "@/lib/alerts/channels/format";

// The address browsers use to reach this deployment, for the extension's
// update URL and the managed configuration.
//
// The configured address (SHIELD360_PUBLIC_URL, else NEXTAUTH_URL) wins: the
// update manifest is public and fetched without a session, so its links must
// not follow whatever Host header a caller sent. Without one, the request's
// own origin is used, as the install script does.

const HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;

function requestOrigin(request: Request): string | null {
	const headers = request.headers;
	const host = (headers.get("x-forwarded-host") || headers.get("host") || "").split(",")[0].trim();
	const proto = (headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
	if (host && HOST.test(host)) {
		const local = host.startsWith("localhost") || host.startsWith("127.");
		const scheme = proto === "http" || proto === "https" ? proto : local ? "http" : "https";
		return `${scheme}://${host}`;
	}
	try {
		const url = new URL(request.url);
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
	} catch {
		return null;
	}
}

export function extensionBaseUrl(
	request: Request,
	env: Record<string, string | undefined> = process.env
): string | null {
	return appBaseUrl(env) || requestOrigin(request);
}

export const EXTENSION_UPDATES_PATH = "/api/extension/updates.xml";
export const EXTENSION_DOWNLOAD_PATH = "/api/extension/download";
