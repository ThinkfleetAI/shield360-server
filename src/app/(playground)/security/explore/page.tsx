"use client";

import ExplorePage from "@/components/(playground)/explore/explore-page";
import { SECURITY_EXPLORE_PATH } from "@/lib/platform/explore/links";

// SHIELD: workspace isolation — Security's own Explore screen, the same as
// Engineering's /explore, read through the routes Security opens
// (lib/modules/routes.ts LOGS_EITHER_API_ROUTES).
export default function SecurityExplorePage() {
	return <ExplorePage basePath={SECURITY_EXPLORE_PATH} />;
}
