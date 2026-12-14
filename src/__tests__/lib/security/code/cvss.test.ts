import { cvss2BaseScore, cvss3BaseScore, severityOfLabel, severityOfScore } from "@/lib/security/code/cvss";

describe("CVSS base scores", () => {
	it.each([
		["CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H", 9.8],
		["CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N", 6.1],
		["CVSS:3.1/AV:L/AC:L/PR:L/UI:N/S:U/C:H/I:N/A:N", 5.5],
		["CVSS:3.0/AV:N/AC:H/PR:N/UI:N/S:U/C:H/I:N/A:N", 5.9],
		["CVSS:3.1/AV:N/AC:L/PR:L/UI:N/S:C/C:H/I:H/A:H", 9.9],
		["CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N", 0],
		["CVSS:3.1/AV:P/AC:H/PR:H/UI:R/S:U/C:L/I:N/A:N", 1.6],
	])("scores %s as %s", (vector, score) => {
		expect(cvss3BaseScore(vector)).toBe(score);
	});

	it("refuses vectors that are not v3 or are incomplete", () => {
		expect(cvss3BaseScore("CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:H/VI:H/VA:H/SC:N/SI:N/SA:N")).toBeNull();
		expect(cvss3BaseScore("CVSS:3.1/AV:N/AC:L")).toBeNull();
		expect(cvss3BaseScore("CVSS:3.1/AV:X/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H")).toBeNull();
	});

	it("scores v2 vectors", () => {
		expect(cvss2BaseScore("AV:N/AC:L/Au:N/C:P/I:P/A:P")).toBe(7.5);
		expect(cvss2BaseScore("(AV:N/AC:M/Au:N/C:N/I:P/A:N)")).toBe(4.3);
		expect(cvss2BaseScore("AV:N/AC:L")).toBeNull();
	});

	it("bands scores and labels", () => {
		expect([9.8, 7, 6.9, 4, 3.9, 0, null].map(severityOfScore)).toEqual(["CRITICAL", "HIGH", "MEDIUM", "MEDIUM", "LOW", "UNKNOWN", "UNKNOWN"]);
		expect(["MODERATE", "important", "Critical", "low", "whatever", 3].map(severityOfLabel)).toEqual(["MEDIUM", "HIGH", "CRITICAL", "LOW", "UNKNOWN", "UNKNOWN"]);
	});
});
