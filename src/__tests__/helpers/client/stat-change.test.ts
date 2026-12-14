// SHIELD: stat-card changes against the previous period. A bare "175%" read
// as a share; a previous period of zero produced "+N00%" against nothing.
import { signedPercent, statChange, statChangeTone } from "@/helpers/client/stat-change";
import getMessage from "@/constants/messages";

const m = getMessage();

describe("statChange", () => {
	it("is nothing when there is no previous value", () => {
		expect(statChange(5, undefined)).toEqual({ kind: "none" });
		expect(statChange(5, null)).toEqual({ kind: "none" });
	});

	it("is new when the previous period had none, rather than a percentage of zero", () => {
		expect(statChange(3, 0)).toEqual({ kind: "new" });
	});

	it("is the same when nothing changed, including zero to zero", () => {
		expect(statChange(0, 0)).toEqual({ kind: "same" });
		expect(statChange(12, 12)).toEqual({ kind: "same" });
	});

	it("is a signed change against the previous period", () => {
		expect(statChange(33, 12)).toEqual({ kind: "change", percent: 175, direction: "up" });
		expect(statChange(97, 100)).toEqual({ kind: "change", percent: -3, direction: "down" });
		expect(statChange(0, 4)).toEqual({ kind: "change", percent: -100, direction: "down" });
	});

	it("words the change with a sign and what it compares against", () => {
		expect(m.STAT_CHANGE_VS_PREVIOUS(signedPercent(175))).toBe("+175% vs previous period");
		expect(m.STAT_CHANGE_VS_PREVIOUS(signedPercent(-3.03))).toBe("-3.03% vs previous period");
	});

	it("colors a rise as bad news when lower is better", () => {
		const up = statChange(4, 1);
		expect(statChangeTone(up)).toBe("good");
		expect(statChangeTone(up, true)).toBe("bad");
		expect(statChangeTone(statChange(1, 4), true)).toBe("good");
		expect(statChangeTone(statChange(1, 1))).toBe("neutral");
		expect(statChangeTone(statChange(1, 0))).toBe("neutral");
	});
});
