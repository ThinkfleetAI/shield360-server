"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import { Loading } from "@/components/(playground)/alerts/parts";
import InvestigationDetail from "@/components/(playground)/investigation-detail/investigation-detail";
import getMessage from "@/constants/messages";

// SHIELD: investigation detail pages — one incident on Details / Timeline /
// Evidence. /alerts/incidents?incident=<id> still opens it in the list.

function IncidentFromUrl() {
	const m = getMessage();
	const params = useParams<{ id: string }>();
	const id = typeof params?.id === "string" ? params.id : "";
	return <InvestigationDetail source="incident" id={id} backHref="/alerts/incidents" backLabel={m.INVT_BACK_INCIDENTS} />;
}

export default function IncidentDetailPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<IncidentFromUrl />
			</Suspense>
		</AlertsShell>
	);
}
