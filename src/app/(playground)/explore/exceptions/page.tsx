"use client";

import { getSignalConfig } from "@/components/(playground)/observability/registry";
import SignalPage from "@/components/(playground)/observability/signal-page";
import getMessage from "@/constants/messages";
import { EXPLORE_EXCEPTIONS_PATH } from "@/lib/platform/explore/links";

// SHIELD: unified explore — the failed spans, a tab of Engineering's Explore screen (was /telemetry?tab=exceptions).
export default function ExploreExceptionsPage() {
	return <SignalPage config={getSignalConfig("exceptions")} path={EXPLORE_EXCEPTIONS_PATH} description={getMessage().EXPLORE_EXCEPTIONS_PURPOSE} />;
}
