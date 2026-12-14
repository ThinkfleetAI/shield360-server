"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import { Loading } from "@/components/(playground)/alerts/parts";
import InvestigationDetail from "@/components/(playground)/investigation-detail/investigation-detail";
import getMessage from "@/constants/messages";

// SHIELD: managed services — one finding the monitoring provider reported,
// as the organization reads it, on Details / Timeline / Evidence.
// /alerts/findings?finding=<id> still highlights it in the list, where it is
// acknowledged, resolved or dismissed.

function FindingFromUrl() {
	const m = getMessage();
	const params = useParams<{ id: string }>();
	const id = typeof params?.id === "string" ? params.id : "";
	return <InvestigationDetail source="managed_finding" id={id} backHref="/alerts/findings" backLabel={m.INVT_BACK_FINDINGS} />;
}

export default function ManagedFindingDetailPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<FindingFromUrl />
			</Suspense>
		</AlertsShell>
	);
}
