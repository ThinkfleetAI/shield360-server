import { classifyAuthor, classifyRework, commitTitle } from "@/lib/platform/ai-code/classify";

describe("classifyRework", () => {
	const within = { hoursSinceAiWrite: 30, windowDays: 30 };

	it("ranks a revert above a fix above an unexplained change", () => {
		expect(classifyRework({ ...within, message: 'Revert "add caching layer"' })).toEqual({ tier: "high", signal: "revert" });
		expect(classifyRework({ ...within, message: "fix N+1 in the users list" })).toEqual({ tier: "medium", signal: "fix_message" });
		expect(classifyRework({ ...within, message: "Handle empty carts (#482)" })).toEqual({ tier: "medium", signal: "issue_ref" });
		expect(classifyRework({ ...within, message: "SHIELD-12 tidy imports" })).toEqual({ tier: "medium", signal: "issue_ref" });
		expect(classifyRework({ ...within, message: "rename helper" })).toEqual({ tier: "low", signal: "churn" });
	});

	it("does not call a change outside the window rework at all", () => {
		expect(classifyRework({ message: "fix", hoursSinceAiWrite: 31 * 24, windowDays: 30 })).toBeNull();
		expect(classifyRework({ message: "fix", hoursSinceAiWrite: Number.NaN, windowDays: 30 })).toBeNull();
		expect(classifyRework({ message: "fix", hoursSinceAiWrite: -1, windowDays: 30 })).toBeNull();
	});
});

describe("classifyAuthor", () => {
	it("trusts a hook that saw the commit", () => {
		expect(classifyAuthor({ shaSeenByHook: true, addedMatched: 0, addedFingerprinted: 10 })).toBe("agent");
	});

	it("otherwise needs at least half of the added lines to be agent-written", () => {
		expect(classifyAuthor({ shaSeenByHook: false, addedMatched: 5, addedFingerprinted: 10 })).toBe("agent");
		expect(classifyAuthor({ shaSeenByHook: false, addedMatched: 4, addedFingerprinted: 10 })).toBe("human");
		expect(classifyAuthor({ shaSeenByHook: false, addedMatched: 0, addedFingerprinted: 0 })).toBe("human");
	});
});

describe("commitTitle", () => {
	it("keeps the first line, bounded", () => {
		expect(commitTitle("fix: thing\n\nlong body")).toBe("fix: thing");
		expect(commitTitle("x".repeat(300))).toHaveLength(200);
	});
});
