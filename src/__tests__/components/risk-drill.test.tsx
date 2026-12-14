/**
 * @jest-environment jsdom
 *
 * SHIELD: risk drill-down — the level lives in the URL (so Back and a shared
 * link return to it) and malformed values never reach a request.
 */

import { drillSearch, isDrilled, parseDrill } from "@/components/(playground)/security/automation/risk-drill";

describe("risk drill level in the URL", () => {
	it("round-trips every level", () => {
		const d = { type: "all" as const, et: "client_network" as const, ek: "203.0.113.0/24", factor: "detection" as const, src: "alert" as const, iid: "al_1" };
		expect(parseDrill(drillSearch(d))).toEqual(d);
		const w = { type: "app" as const, from: "2027-02-14T10:00:00.000Z", to: "2027-02-15T10:00:00.000Z" };
		expect(parseDrill(drillSearch(w))).toEqual(w);
		expect(isDrilled({ type: "all" })).toBe(false);
		expect(isDrilled(w)).toBe(true);
	});

	it("drops malformed values", () => {
		expect(parseDrill("?type=planet&et=planet&ek=x&factor=detection&src=alert&iid=../x&from=nope&to=nope")).toEqual({ type: "all" });
		expect(parseDrill("?factor=detection")).toEqual({ type: "all" });
	});
});
