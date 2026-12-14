import TraceDetailPage from "@/components/(playground)/observability/trace-detail-page";

export default async function Page(props: { params: Promise<{ id: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = await props.params;
	return <TraceDetailPage spanId={params.id} type="exceptions" />;
}
