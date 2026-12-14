// SHIELD: landing — /home holds no page: it redirects to the landing page with its query kept.
const redirect = jest.fn((url: string) => {
	throw new Error(`NEXT_REDIRECT ${url}`);
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
const snapshot = jest.fn();
jest.mock("@/lib/modules/snapshot", () => ({ moduleAccessSnapshot: () => snapshot() }));

import HomePage from "@/app/(playground)/home/page";

const go = (search: Record<string, string | string[]>) => HomePage({ searchParams: Promise.resolve(search) }).catch((e: Error) => e.message);

beforeEach(() => {
	redirect.mockClear();
	snapshot.mockReset();
});

describe("/home", () => {
	it("sends people to the Security command center, query kept", async () => {
		snapshot.mockResolvedValue({ enforced: false, granted: [] });
		expect(await go({ window: "24h" })).toBe("NEXT_REDIRECT /security?window=24h");
		expect(redirect).toHaveBeenCalledWith("/security?window=24h");
	});

	it("sends an organization without Security to its own workspace home", async () => {
		snapshot.mockResolvedValue({ enforced: true, granted: ["developer", "observability"] });
		expect(await go({})).toBe("NEXT_REDIRECT /command");
	});

	it("sends an Auditor to Compliance", async () => {
		snapshot.mockResolvedValue({ enforced: true, granted: ["compliance"], roleView: "auditor" });
		expect(await go({})).toBe("NEXT_REDIRECT /compliance");
	});
});
