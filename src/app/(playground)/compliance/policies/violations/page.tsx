import { redirect } from "next/navigation";
import { legacyDetectionRedirect } from "@/lib/detections/links";

// SHIELD: security consolidation — Policies → Violations is a source of the one Detections list
// now; bare, this opens the list narrowed to it, and with a query (a record or
// a filter) its own view under /detections. Old links keep working.
export default async function Page(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
	redirect(legacyDetectionRedirect("violations", await props.searchParams));
}
