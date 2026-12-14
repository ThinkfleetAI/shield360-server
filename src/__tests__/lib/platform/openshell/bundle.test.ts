/**
 * @jest-environment node
 */
// SHIELD: OpenShell enforcement — the signed bundle: what the server signs is
// what the collector verifies (the Go side checks the same fixture in
// cli/internal/collector/openshell), and a bundle changed after signing, or
// signed for another machine, is refused before anything is applied.
// Regenerate the shared fixture with UPDATE_OPENSHELL_GOLDEN=1.

import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import { type BundlePayload, BUNDLE_KIND, bundleKey, policyHashOf, signBundle, verifyBundle } from "@/lib/platform/openshell/bundle";

const FIXTURE = join(__dirname, "../../../../../../../cli/internal/collector/openshell/testdata/signed-bundle.json");
const TOKEN = "s360c_fixture-openshell-interop";
const POLICY = "version: 1\nnetwork_policies: {}\n";

const payload = (overrides: Partial<BundlePayload> = {}): BundlePayload => ({
	kind: BUNDLE_KIND,
	v: 1,
	databaseConfigId: "env-fixture",
	issuedAt: "2026-10-23T12:00:00.000Z",
	translatorVersion: "2026-10-23.1",
	policyHash: policyHashOf(POLICY),
	policyYaml: POLICY,
	delivery: { mode: "sandboxes", sandboxes: [], gateway: "" },
	source: { organisationVersion: 7, environmentVersion: null, settingsHash: "f".repeat(64), requireApproval: true },
	report: { translated: 1, partial: 0, unsupported: 2, not_applicable: 0 },
	...overrides,
});

describe("signed OpenShell bundles", () => {
	it("derives the same key from the token and from the hash the server stores", () => {
		const tokenHash = createHash("sha256").update(TOKEN).digest("hex");
		expect(bundleKey({ token: TOKEN }).equals(bundleKey({ tokenHash }))).toBe(true);
		expect(bundleKey({ token: TOKEN }).equals(bundleKey({ token: `${TOKEN}x` }))).toBe(false);
	});

	it("writes the fixture the collector verifies", () => {
		const bundle = signBundle(payload(), bundleKey({ token: TOKEN }));
		const text = `${JSON.stringify({ token: TOKEN, bundle }, null, 2)}\n`;
		if (process.env.UPDATE_OPENSHELL_GOLDEN === "1") writeFileSync(FIXTURE, text);
		expect(text).toBe(readFileSync(FIXTURE, "utf8"));
	});

	it("verifies a good bundle and refuses a tampered or foreign one", () => {
		const key = bundleKey({ token: TOKEN });
		const bundle = signBundle(payload(), key);
		const verified = verifyBundle(bundle, key);
		expect(verified.ok && verified.payload.source.organisationVersion).toBe(7);

		const tampered = { ...bundle, payload: bundle.payload.replace('"sandboxes"', '"global"') };
		expect(verifyBundle(tampered, key)).toEqual({ ok: false, reason: "signature" });
		expect(verifyBundle(bundle, bundleKey({ token: "s360c_other-machine" }))).toEqual({ ok: false, reason: "signature" });
		expect(verifyBundle({ ...bundle, signature: "zz" }, key)).toEqual({ ok: false, reason: "malformed" });
		expect(verifyBundle({ ...bundle, alg: "none" }, key)).toEqual({ ok: false, reason: "malformed" });
		const wrongHash = signBundle(payload({ policyHash: "0".repeat(64) }), key);
		expect(verifyBundle(wrongHash, key)).toEqual({ ok: false, reason: "policy_hash" });
	});

	it("carries no credential: the token never appears in the bundle", () => {
		const bundle = signBundle(payload(), bundleKey({ token: TOKEN }));
		expect(JSON.stringify(bundle)).not.toContain(TOKEN);
		expect(JSON.stringify(bundle)).not.toContain(createHash("sha256").update(TOKEN).digest("hex"));
	});
});
