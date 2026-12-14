import {
	getShield360Edition,
	isCloudEdition,
	isEnterpriseEdition,
} from "@/lib/edition";

describe("Shield360 edition helpers", () => {
	const originalEdition = process.env.SHIELD360_EDITION;

	afterEach(() => {
		if (originalEdition === undefined) {
			delete process.env.SHIELD360_EDITION;
		} else {
			process.env.SHIELD360_EDITION = originalEdition;
		}
	});

	it.each([
		[undefined, "oss"],
		["oss", "oss"],
		["invalid", "oss"],
		["enterprise", "enterprise"],
		["cloud", "cloud"],
	])("normalizes %s to %s", (input, expected) => {
		if (input === undefined) {
			delete process.env.SHIELD360_EDITION;
		} else {
			process.env.SHIELD360_EDITION = input;
		}

		expect(getShield360Edition()).toBe(expected);
		expect(isEnterpriseEdition()).toBe(expected === "enterprise");
		expect(isCloudEdition()).toBe(expected === "cloud");
	});
});
