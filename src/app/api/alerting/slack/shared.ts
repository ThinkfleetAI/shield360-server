import { appBaseUrl } from "@/lib/alerts/channels/format";

/** Back to Alerts → Channels, with what happened in the query string. */
export function channelsPage(query: Record<string, string>, cookie?: string): Response {
	const base = appBaseUrl() || "";
	const headers: Record<string, string> = { Location: `${base}/alerts/channels?${new URLSearchParams(query)}`, "Cache-Control": "no-store" };
	if (cookie) headers["Set-Cookie"] = cookie;
	return new Response(null, { status: 302, headers });
}
