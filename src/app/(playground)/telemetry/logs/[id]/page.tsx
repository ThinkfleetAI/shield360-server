// SHIELD: application logs — the full-screen view of one log record (the
// list's sheet opens on this page with "Full screen").
import LogDetailPage from "@/components/(playground)/observability/log-detail-page";

export default async function Page(props: { params: Promise<{ id: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = await props.params;
	return <LogDetailPage id={decodeURIComponent(params.id)} />;
}
