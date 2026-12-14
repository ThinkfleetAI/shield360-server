/**
 * SHIELD: email safety screen — the level and filters live in the URL, so Back
 * and a shared link return to them; a case's evidence opens the kept email.
 */
import { emailDrillSearch, parseEmailDrill } from "@/components/(playground)/security/email-threats/email-threats";
import { emailThreatFromRef, emailThreatHref } from "@/lib/security/email-safety/types";

describe("email threats drill", () => {
	it("round-trips filters and the open email through the URL", () => {
		const d = parseEmailDrill("?days=30&verdict=suspicious&host=evil.example&id=t1&junk=1");
		expect(d).toEqual({ days: "30", verdict: "suspicious", host: "evil.example", id: "t1" });
		expect(emailDrillSearch(d)).toBe("?days=30&verdict=suspicious&host=evil.example&id=t1");
		expect(emailDrillSearch(d, ["id"])).toBe("?days=30&verdict=suspicious&host=evil.example");
	});

	it("maps a case evidence ref to the kept email", () => {
		expect(emailThreatFromRef("email-threat:abc_1")).toBe("abc_1");
		expect(emailThreatFromRef("rule:x")).toBeNull();
		expect(emailThreatHref("abc_1")).toBe("/security/email-threats?id=abc_1");
	});
});
