"use client";

import { getSignalConfig } from "@/components/(playground)/observability/registry";
import SignalPage from "@/components/(playground)/observability/signal-page";
import getMessage from "@/constants/messages";
import { EXPLORE_METRICS_PATH } from "@/lib/platform/explore/links";

// SHIELD: unified explore — the metrics list, a tab of Engineering's Explore screen (was /telemetry?tab=metrics).
export default function ExploreMetricsPage() {
	return <SignalPage config={getSignalConfig("metrics")} path={EXPLORE_METRICS_PATH} description={getMessage().EXPLORE_METRICS_PURPOSE} />;
}
