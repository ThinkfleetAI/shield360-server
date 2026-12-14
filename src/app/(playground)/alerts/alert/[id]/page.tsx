"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import AlertsShell from "@/components/(playground)/alerts/alerts-shell";
import { AlertSilenceActions } from "@/components/(playground)/alerts/alert-actions";
import { Loading } from "@/components/(playground)/alerts/parts";
import InvestigationDetail from "@/components/(playground)/investigation-detail/investigation-detail";
import getMessage from "@/constants/messages";
import type { AlertView } from "@/lib/alerts/shared";

// SHIELD: investigation detail pages — one alert on Details / Timeline /
// Evidence. "Silence" in its next steps is the inbox's own snooze and
// acknowledge menu (its routes check the permission).

function AlertFromUrl() {
	const m = getMessage();
	const params = useParams<{ id: string }>();
	const id = typeof params?.id === "string" ? params.id : "";
	return (
		<InvestigationDetail
			source="alert"
			id={id}
			backHref="/alerts"
			backLabel={m.INVT_BACK_ALERTS}
			renderInline={(step, bundle, reload) => {
				if (step.inline?.kind !== "alert_silence") return undefined;
				const record = bundle.record as { alert?: AlertView; canManage?: boolean } | undefined;
				return record?.alert ? <AlertSilenceActions alert={record.alert} canManage={!!record.canManage} onChange={() => reload()} /> : null;
			}}
		/>
	);
}

export default function AlertDetailPage() {
	return (
		<AlertsShell>
			<Suspense fallback={<Loading />}>
				<AlertFromUrl />
			</Suspense>
		</AlertsShell>
	);
}
