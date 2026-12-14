import { COLLECTION_LINKS, COLLECTION_TABS, collectionTab, collectionTabLink } from "@/lib/platform/collector/collection-links";

describe("collection settings tabs", () => {
	it("opens a known tab", () => {
		expect(collectionTab("models")).toBe(COLLECTION_TABS.models);
		expect(collectionTab("proxy")).toBe(COLLECTION_TABS.proxy);
	});

	it("falls back to the collectors tab", () => {
		expect(collectionTab(undefined)).toBe(COLLECTION_TABS.collectors);
		expect(collectionTab("")).toBe(COLLECTION_TABS.collectors);
		expect(collectionTab("setup")).toBe(COLLECTION_TABS.collectors);
	});

	it("links to a tab", () => {
		expect(collectionTabLink(COLLECTION_TABS.data)).toBe("/settings/collection?tab=data");
		expect(COLLECTION_LINKS.approvedModels).toBe("/settings/collection?tab=models");
	});
});
