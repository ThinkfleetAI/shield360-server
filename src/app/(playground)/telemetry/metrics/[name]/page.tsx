import MetricDetailPage from "@/components/(playground)/observability/metric-detail-page";

export default async function Page(props: { params: Promise<{ name: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = await props.params;
	return <MetricDetailPage name={decodeURIComponent(params.name)} />;
}
