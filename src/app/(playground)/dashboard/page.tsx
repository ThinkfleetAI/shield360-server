"use client";
import { useEffect } from "react";
import { usePostHog } from "posthog-js/react";
import { CLIENT_EVENTS } from "@/constants/events";
import Filter from "@/components/(playground)/filter";
import RawTelemetryRetentionNotice from "@/components/(playground)/filter/retention-notice";
import {
	DashboardTypeFilter,
	DashboardTypeGraphContainer,
} from "./dashboard-type";

export default function DashboardPage() {
	const posthog = usePostHog();

	useEffect(() => {
		posthog?.capture(CLIENT_EVENTS.DASHBOARD_DETAIL_PAGE_VISITED);
	}, []);

	return (
		<>
			<div className="flex items-center w-full justify-between mb-4">
				{/* SHIELD: the LLM dashboard reads raw telemetry. */}
				<Filter rawTelemetry />
				<DashboardTypeFilter />
			</div>
			<RawTelemetryRetentionNotice className="mb-4" />
			<DashboardTypeGraphContainer />
		</>
	);
}
