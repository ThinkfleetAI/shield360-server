// SHIELD: resource merging — what the entity pages read about one merged
// resource. Safe in the browser.

import type { DetailTarget } from "@/lib/infrastructure/shared";
import type { Resource, ResourceType } from "@/lib/resources/identity";

export type ResourceView = {
	target: DetailTarget;
	type: ResourceType;
	/** The resource the page names, merged from every source; null when nothing reported it in the window. */
	resource: Resource | null;
	/** Other resources reported under the same name (a different machine, say): never merged with it. */
	others: Resource[];
	since: string;
	until: string;
	/** Tables that could not be read; the rest still count. */
	partial?: string[];
};
