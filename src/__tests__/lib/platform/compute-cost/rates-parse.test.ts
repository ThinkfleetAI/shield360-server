import { parseRateOverride, rateNameOf, rateOf } from "@/lib/platform/compute-cost/shared";

describe("compute rate parsing", () => {
	it("accepts both rates with a bill project, and clearing everything", () => {
		expect(parseRateOverride({ cluster: " prod ", cpuCoreHour: "0.04", memGiBHour: 0.005, billProject: " eks " })).toEqual({
			ok: true,
			value: { cluster: "prod", cpuCoreHour: 0.04, memGiBHour: 0.005, billProject: "eks" },
		});
		expect(parseRateOverride({ cluster: "prod" })).toEqual({ ok: true, value: { cluster: "prod", cpuCoreHour: null, memGiBHour: null, billProject: null } });
	});

	it.each([
		[null, "body"],
		[[], "body"],
		[{ cluster: "" }, "cluster"],
		[{ cluster: "a\u0000b" }, "cluster"],
		[{ cluster: "x".repeat(257) }, "cluster"],
		[{ cluster: "prod", cpuCoreHour: 0, memGiBHour: 0.1 }, "cpuCoreHour"],
		[{ cluster: "prod", cpuCoreHour: -1, memGiBHour: 0.1 }, "cpuCoreHour"],
		[{ cluster: "prod", cpuCoreHour: 101, memGiBHour: 0.1 }, "cpuCoreHour"],
		[{ cluster: "prod", cpuCoreHour: "NaN", memGiBHour: 0.1 }, "cpuCoreHour"],
		[{ cluster: "prod", cpuCoreHour: 0.1 }, "memGiBHour"],
		[{ cluster: "prod", memGiBHour: 0.1 }, "cpuCoreHour"],
		[{ cluster: "prod", billProject: 7 }, "billProject"],
		[{ cluster: "(servers)", billProject: "eks" }, "billProject"],
	])("refuses %j naming %s", (body, field) => {
		expect(parseRateOverride(body)).toEqual({ ok: false, field });
	});

	it("reads rates and names strictly", () => {
		expect(rateOf("")).toBeNull();
		expect(rateOf(Infinity)).toBeUndefined();
		expect(rateOf({})).toBeUndefined();
		expect(rateNameOf(42)).toBeNull();
	});
});
