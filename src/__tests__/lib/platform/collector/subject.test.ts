import { quote, subjectOf, subjectWhere } from "@/lib/platform/collector/subject";

describe("the person and computer filter", () => {
	it("reads names from the request, ignoring blanks and non-strings", () => {
		expect(subjectOf({ userName: " alice ", hostName: "" })).toEqual({ userName: "alice", hostName: undefined });
		expect(subjectOf({ userName: 7, hostName: ["x"] })).toEqual({ userName: undefined, hostName: undefined });
		expect(subjectOf(null)).toEqual({ userName: undefined, hostName: undefined });
	});

	it("adds nothing when it names nobody", () => {
		expect(subjectWhere({})).toBe("");
	});

	it("filters by person, computer, or both", () => {
		expect(subjectWhere({ userName: "alice" })).toBe("AND user_name = 'alice'");
		expect(subjectWhere({ userName: "alice", hostName: "mbp-7" })).toBe(
			"AND user_name = 'alice' AND host_name = 'mbp-7'"
		);
	});

	// Names are escaped, not rejected: an apostrophe is an ordinary name.
	it("cannot be used to break out of the literal", () => {
		expect(quote("o'brien")).toBe("'o\\'brien'");
		expect(quote("x\\' OR 1=1 --")).toBe("'x\\\\\\' OR 1=1 --'");
		const nul = String.fromCharCode(0);
		expect(quote(`a${nul}b\nc`)).toBe("'abc'");
	});
});
