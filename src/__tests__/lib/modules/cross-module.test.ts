/**
 * @jest-environment node
 */

// SHIELD: product modules — every audited cross-module fetch
// (lib/modules/cross-module.ts) guards its request: the component asks
// CrossModulePanel or useCrossModuleLock about the API path before the
// request is made, the path belongs to the module the entry names, and a
// teaser names what it would show.

import fs from "fs";
import path from "path";
import { CROSS_MODULE_FETCHES } from "@/lib/modules/cross-module";
import { moduleForApiPath } from "@/lib/modules/routes";
import * as messages from "@/constants/messages/en";

const SRC = path.join(__dirname, "..", "..", "..");

describe("cross-module fetches", () => {
	it.each(CROSS_MODULE_FETCHES.map((entry) => [entry.file, entry.api, entry] as const))("%s guards %s", (_file, _api, entry) => {
		const source = fs.readFileSync(path.join(SRC, entry.file), "utf8");
		expect(source).toMatch(/CrossModulePanel|useCrossModuleLock/);
		expect(source).toContain(entry.api);
		expect(moduleForApiPath(entry.api)).toBe(entry.module);
		if (entry.show === "teaser") {
			expect(entry.what).toBeTruthy();
			expect(messages.MODULE_TEASER_WHAT(entry.what as string)).not.toBe("this");
		}
	});

	it("covers the Security person page's spend, the case the decision names", () => {
		const person = CROSS_MODULE_FETCHES.filter((e) => e.file.endsWith("collector/subject-details.tsx"));
		expect(person.map((e) => [e.api, e.module, e.show])).toEqual([
			["/api/visibility/spend-report", "finance", "teaser"],
			["/api/visibility/vendor-spend", "finance", "omitted"],
		]);
		expect(messages.MODULE_TEASER("Finance", messages.MODULE_TEASER_WHAT("spend"))).toBe("Add Finance to see spend");
	});
});
