import {
	BROWSING_ORDER,
	COLLECTION_DIMENSIONS,
	CONTENT_CAPTURE_ORDER,
	type CollectionDimension,
	type CollectionLevels,
	DIMENSION_ORDER,
	NETWORK_ORDER,
	allowedLevels,
	personKey,
	rank,
	resolveCollection,
	validateOverride,
} from "@/lib/platform/collector/collection-levels";

// The one rule: what applies to a person is the lower of the organisation's
// level and their own, per dimension. These tables walk every combination.

const TOP: CollectionLevels = { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" };

function combos<K extends CollectionDimension>(dimension: K) {
	const order = DIMENSION_ORDER[dimension] as readonly string[];
	const rows: [string, string | null, string][] = [];
	for (const org of order) {
		for (const person of [null, ...order]) {
			const expected = person === null ? org : order[Math.min(order.indexOf(org), order.indexOf(person))];
			rows.push([org, person, expected]);
		}
	}
	return rows;
}

describe("level order", () => {
	it("orders every dimension least first", () => {
		expect(BROWSING_ORDER).toEqual(["off", "domains", "full"]);
		expect(NETWORK_ORDER).toEqual(["off", "connections", "fingerprints"]);
		expect(CONTENT_CAPTURE_ORDER).toEqual(["minimal", "metadata_only", "full"]);
	});
});

describe.each(COLLECTION_DIMENSIONS)("resolveCollection: %s", (dimension) => {
	it.each(combos(dimension))("organisation %s, person %s → %s", (org, person, expected) => {
		const orgLevels = { ...TOP, [dimension]: org } as CollectionLevels;
		const override = person === null ? {} : { [dimension]: person };
		const out = resolveCollection(orgLevels, [override]);
		expect(out[dimension]).toBe(expected);
		// Never above the organisation, whatever the override says.
		expect(rank(dimension, out[dimension])).toBeLessThanOrEqual(rank(dimension, org));
		// The other dimensions follow the organisation.
		for (const other of COLLECTION_DIMENSIONS.filter((d) => d !== dimension)) {
			expect(out[other]).toBe(orgLevels[other]);
		}
	});
});

describe("resolveCollection", () => {
	it("is the organization's policy when nobody is narrowed", () => {
		expect(resolveCollection(TOP)).toEqual(TOP);
		expect(resolveCollection(TOP, [null, undefined, {}])).toEqual(TOP);
	});

	it("takes the strictest of several people, per dimension", () => {
		const out = resolveCollection(TOP, [
			{ browsing: "domains" },
			{ network: "off", contentCapture: "metadata_only" },
			{ browsing: "full", contentCapture: "full" },
		]);
		expect(out).toEqual({ browsing: "domains", network: "off", contentCapture: "metadata_only", aiSoftware: "on" });
	});

	it("clamps an override stored above the organization (org downgraded after it was set)", () => {
		// Set while the organisation collected full URLs and full content...
		const override = { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" } as const;
		// ...then the organisation lowered everything.
		const org: CollectionLevels = { browsing: "off", network: "off", contentCapture: "minimal", aiSoftware: "off" };
		expect(resolveCollection(org, [override])).toEqual(org);
	});

	it("keeps an explicit lower override lower when the organization raises its level", () => {
		const override = { browsing: "domains", contentCapture: "metadata_only" } as const;
		const before = resolveCollection({ browsing: "domains", network: "off", contentCapture: "metadata_only", aiSoftware: "on" }, [override]);
		const after = resolveCollection(TOP, [override]);
		expect(before).toMatchObject({ browsing: "domains", contentCapture: "metadata_only" });
		expect(after).toMatchObject({ browsing: "domains", contentCapture: "metadata_only", network: "fingerprints" });
	});

	it("reads a level it does not recognize as the lowest, on either side", () => {
		const bogus = { browsing: "everything", network: "all", contentCapture: "raw", aiSoftware: "yes" } as unknown as CollectionLevels;
		expect(resolveCollection(bogus)).toEqual({ browsing: "off", network: "off", contentCapture: "minimal", aiSoftware: "off" });
		expect(resolveCollection(TOP, [bogus])).toEqual({ browsing: "off", network: "off", contentCapture: "minimal", aiSoftware: "off" });
	});
});

describe("validateOverride", () => {
	describe.each(COLLECTION_DIMENSIONS)("%s", (dimension) => {
		const order = DIMENSION_ORDER[dimension] as readonly string[];
		const cases: [string, string, boolean][] = [];
		for (const org of order) for (const person of order) cases.push([org, person, order.indexOf(person) <= order.indexOf(org)]);

		it.each(cases)("organisation %s, requested %s → accepted %s", (org, requested, accepted) => {
			const result = validateOverride({ [dimension]: requested }, { ...TOP, [dimension]: org } as CollectionLevels);
			if (accepted) {
				expect(result).toEqual({ ok: true, override: { [dimension]: requested } });
			} else {
				expect(result).toEqual({ ok: false, reason: "raises", dimension });
			}
		});
	});

	it("treats null and absent as following the organization", () => {
		expect(validateOverride({ browsing: null }, TOP)).toEqual({ ok: true, override: {} });
		expect(validateOverride({}, TOP)).toEqual({ ok: true, override: {} });
	});

	it.each([
		["not an object", "full"],
		["an array", ["off"]],
		["null", null],
		["an unknown level", { browsing: "everything" }],
		["a number", { network: 1 }],
	])("refuses %s", (_label, input) => {
		expect(validateOverride(input, TOP)).toMatchObject({ ok: false, reason: "shape" });
	});

	it("ignores fields that are not collection dimensions", () => {
		expect(validateOverride({ agentGuard: "off", browsing: "off" }, TOP)).toEqual({ ok: true, override: { browsing: "off" } });
	});
});

describe("allowedLevels", () => {
	it.each(COLLECTION_DIMENSIONS)("offers only the organization's level and below for %s", (dimension) => {
		const order = DIMENSION_ORDER[dimension] as readonly string[];
		order.forEach((org, i) => {
			expect(allowedLevels(dimension, org as never)).toEqual(order.slice(0, i + 1));
		});
	});
});

describe("personKey", () => {
	it("matches account names case-insensitively and ignores surrounding space", () => {
		expect(personKey(" Alice ")).toBe("alice");
		expect(personKey("CORP\\Alice")).toBe("alice");
		expect(personKey(undefined)).toBe("");
		expect(personKey(42)).toBe("");
	});
});
