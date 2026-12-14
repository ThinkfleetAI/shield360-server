// SHIELD: the tabs of Settings -> Collection & deployment, for links from the
// home checklist, the inventory, the analyst and the enforcement policy.

export const COLLECTION_PATH = "/settings/collection";

export const COLLECTION_TABS = {
	collectors: "collectors",
	browser: "browser",
	proxy: "proxy",
	ide: "ide",
	data: "data",
	// SHIELD: log pipelines — per-environment log processors at ingest.
	logs: "logs",
	models: "models",
} as const;
export type CollectionTab = (typeof COLLECTION_TABS)[keyof typeof COLLECTION_TABS];

const TAB_VALUES: readonly string[] = Object.values(COLLECTION_TABS);

export const collectionTabLink = (tab: CollectionTab) => `${COLLECTION_PATH}?tab=${tab}`;

/** The tab a ?tab= value opens; unknown values open the first tab. */
export function collectionTab(requested: string | null | undefined): CollectionTab {
	return requested && TAB_VALUES.includes(requested) ? (requested as CollectionTab) : COLLECTION_TABS.collectors;
}

export const COLLECTION_LINKS = {
	collectors: collectionTabLink(COLLECTION_TABS.collectors),
	approvedModels: collectionTabLink(COLLECTION_TABS.models),
} as const;
