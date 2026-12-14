import { redirect } from "next/navigation";
import RuntimeEventsView from "@/components/(playground)/detections/runtime-events-view";
import { legacyDetectionRedirect } from "@/lib/detections/links";

// SHIELD: security consolidation — Runtime events was a tab of Detections and
// is the Edge and Tetragon sources' own view now: bare, it is the one list
// narrowed to them; with a query (?source=, a filter, a window — what links
// and the view itself carry), the view.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	const search = await props.searchParams;
	if (!Object.keys(search || {}).length) redirect(legacyDetectionRedirect("runtime", {}));
	return <RuntimeEventsView />;
}
