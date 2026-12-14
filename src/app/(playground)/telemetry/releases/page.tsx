import { redirect } from "next/navigation";

// SHIELD: release tracking moved to /releases; old links and alerts keep working.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	const query = new URLSearchParams();
	for (const [key, value] of Object.entries(searchParams || {})) {
		for (const one of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, one);
	}
	const rest = query.toString();
	redirect(rest ? `/releases?${rest}` : "/releases");
}
