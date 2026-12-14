import { redirect } from "next/navigation";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";

// SHIELD: response rules are the Automatic responses tab of Security → Rules
// now; old links, alerts and bookmarks keep working (a #response-rule-<id>
// anchor is kept by the browser across the redirect).
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	const query = new URLSearchParams(RESPONSE_RULES_PATH.split("?")[1] ?? "");
	for (const [key, value] of Object.entries(searchParams || {})) {
		if (key === "tab") continue;
		for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, one);
	}
	redirect(`${RESPONSE_RULES_PATH.split("?")[0]}?${query.toString()}`);
}
