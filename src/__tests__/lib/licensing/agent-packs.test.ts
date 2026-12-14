/**
 * @jest-environment node
 *
 * SHIELD: open-core agents — the pack catalogue and the licensed feature
 * table: every pack's content matches the hash its version records (a content
 * change needs a new version and sequence), sequences only rise, every pack's
 * feature is a licensed agent feature, and the agents' copy of the feature
 * table (cli/ee/entitle/features.json) is the server's.
 */

import { readFileSync } from "fs";
import { join } from "path";
import { AGENT_FEATURES, agentFeaturesFor } from "@/lib/licensing/agent-features";
import { AGENT_PACKS, contentHash, findPack, PACK_NAME, PACK_VERSION, packModule, parsePackRequest } from "@/lib/licensing/packs";
import { MODULE_IDS } from "@/lib/modules/catalog";

it("records each pack version's content hash, with sequences that only rise", () => {
	for (const [name, def] of Object.entries(AGENT_PACKS)) {
		expect(PACK_NAME.test(name)).toBe(true);
		expect(AGENT_FEATURES[def.feature]).toBeDefined();
		let previous = 0;
		for (const v of def.versions) {
			expect({ name, version: v.version, sha256: contentHash(v.content()) }).toEqual({ name, version: v.version, sha256: v.sha256 });
			expect(PACK_VERSION.test(v.version)).toBe(true);
			expect(v.sequence).toBeGreaterThan(previous);
			previous = v.sequence;
		}
	}
});

it("finds the current version, or the one named", () => {
	expect(findPack({ name: "sequence" })?.version.version).toBe(AGENT_PACKS.sequence.versions.at(-1)?.version);
	expect(findPack({ name: "sequence", version: "0.0.0" })).toBeNull();
	expect(findPack({ name: "__proto__" })).toBeNull();
	expect(findPack({ name: "constructor" })).toBeNull();
	expect(packModule("sequence")).toBe("security");
	expect(packModule("toString")).toBeNull();
});

it("parses names lists strictly", () => {
	expect(parsePackRequest("sequence, injection@2026.11.18,sequence")).toEqual([{ name: "sequence" }, { name: "injection", version: "2026.11.18" }]);
	for (const bad of [null, "", " ", "A", "a@", "a@b@c", "a/b", "a,,b"]) expect({ bad, parsed: parsePackRequest(bad) }).toEqual({ bad, parsed: null });
});

it("grants each feature by its module", () => {
	expect(agentFeaturesFor([])).toEqual([]);
	expect(agentFeaturesFor(["observability"])).toEqual(["collector.span_alerts"]);
	expect(agentFeaturesFor([...MODULE_IDS]).length).toBe(Object.keys(AGENT_FEATURES).length);
	for (const granting of Object.values(AGENT_FEATURES)) expect(MODULE_IDS).toContain(granting);
});

it("is the same feature table the commercial agents carry", () => {
	const goCopy = JSON.parse(readFileSync(join(__dirname, "../../../../../../cli/ee/entitle/features.json"), "utf8"));
	expect(goCopy.features).toEqual(AGENT_FEATURES);
});
