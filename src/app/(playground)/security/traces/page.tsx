import { redirectToExplore } from "@/lib/platform/explore/redirect";

// SHIELD: unified explore — this explorer moved to the Explore screen; old links keep working.
export default async function SecurityTracesPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	return redirectToExplore("/security/traces", props.searchParams);
}
