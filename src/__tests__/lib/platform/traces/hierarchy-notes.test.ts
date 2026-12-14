import { hierarchyNotes } from "@/lib/platform/traces/hierarchy-notes";
import {
	OBSERVABILITY_HIERARCHY_SESSION_ROOT_PENDING,
} from "@/constants/messages/en";

describe("hierarchyNotes", () => {
	it("says nothing for a whole trace with every parent present", () => {
		expect(
			hierarchyNotes({ total: 12, offset: 0, limit: 12, shown: 12, missingParents: [] })
		).toEqual({ page: undefined, missingParent: undefined, hasEarlier: false, hasLater: false });
		expect(hierarchyNotes(undefined)).toEqual({ hasEarlier: false, hasLater: false });
	});

	it("shows which slice of a long trace is on screen, with paging both ways", () => {
		const notes = hierarchyNotes({ total: 12000, offset: 5000, limit: 5000, shown: 5000 });
		expect(notes.page).toBe("Showing spans 5,001–10,000 of 12,000 in this trace");
		expect(notes.hasEarlier).toBe(true);
		expect(notes.hasLater).toBe(true);

		const last = hierarchyNotes({ total: 12000, offset: 10000, limit: 5000, shown: 2000 });
		expect(last.page).toBe("Showing spans 10,001–12,000 of 12,000 in this trace");
		expect(last.hasLater).toBe(false);
	});

	it("explains a coding-agent session root that has not arrived", () => {
		const notes = hierarchyNotes({
			total: 2,
			offset: 0,
			limit: 5000,
			shown: 2,
			missingParents: [{ spanId: "2aa7c9d85c8d4146", children: 2 }],
			codingAgent: true,
		});
		expect(notes.missingParent).toBe(OBSERVABILITY_HIERARCHY_SESSION_ROOT_PENDING);
		expect(notes.missingParent).toMatch(/not received yet/);
	});

	it("names how many spans lost their parent on other traces", () => {
		const notes = hierarchyNotes({
			total: 3,
			offset: 0,
			limit: 5000,
			shown: 3,
			missingParents: [
				{ spanId: "p1", children: 2 },
				{ spanId: "p2", children: 1 },
			],
		});
		expect(notes.missingParent).toBe(
			"Parent span not exported for 3 spans; the tree starts at the nearest span received."
		);
	});
});
