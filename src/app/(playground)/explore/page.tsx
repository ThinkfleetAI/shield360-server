"use client";

import ExplorePage from "@/components/(playground)/explore/explore-page";
import { EXPLORE_PATH } from "@/lib/platform/explore/links";

// SHIELD: unified explore — Engineering's one screen for logs and spans.
export default function EngineeringExplorePage() {
	return <ExplorePage basePath={EXPLORE_PATH} />;
}
