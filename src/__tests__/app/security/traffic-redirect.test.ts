/**
 * @jest-environment node
 *
 * SHIELD: one Live view — /traffic is Live's Outbound direction now: the old
 * address redirects there with its query kept, so links and bookmarks land.
 */
const redirect = jest.fn((url: string) => {
	throw new Error(`redirect:${url}`);
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));

import TrafficPage from "@/app/(playground)/traffic/page";

const target = async (query: Record<string, string | string[]> = {}) => {
	await expect(TrafficPage({ searchParams: Promise.resolve(query) })).rejects.toThrow(/^redirect:/);
	return String(redirect.mock.calls.at(-1)?.[0]);
};

beforeEach(() => redirect.mockClear());

describe("/traffic", () => {
	it("opens the outbound view of Security → Live", async () => {
		expect(await target()).toBe("/security/live?view=outbound");
	});

	it("keeps its query, and the view stays outbound", async () => {
		expect(await target({ scope: "environment", view: "both", tag: ["a", "b"] })).toBe("/security/live?view=outbound&scope=environment&tag=a&tag=b");
	});
});
