import { redirect } from "next/navigation";
import { legacyExploreHref } from "./links";

// SHIELD: unified explore — an old explorer page sends its visitor to the
// Explore screen with every query parameter it was given (links.ts
// LEGACY_EXPLORE_ROUTES), so bookmarks and alert links keep working.

type SearchParams = Promise<Record<string, string | string[] | undefined>> | undefined;

export async function redirectToExplore(path: string, searchParams: SearchParams): Promise<never> {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const params = (await searchParams) || {};
	redirect(legacyExploreHref(path, params) ?? path);
}
