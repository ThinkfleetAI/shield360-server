/**
 * @jest-environment node
 *
 * SHIELD: code security — the CycloneDX 1.5 export: components with their
 * package URLs and AI property, vulnerabilities linked by bom-ref, and no
 * misconfigurations or secrets.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { buildCycloneDx } from "@/lib/security/code/cyclonedx";

const scan = { id: "scan_1", app: "orders", targetType: "image", targetName: "ghcr.io/acme/orders:1", commit: "abc1234", branch: "main", scanner: "trivy", scannerVersion: "0.76.1", createdAt: new Date("2026-11-01T00:00:00Z") };

describe("buildCycloneDx", () => {
	const bom = buildCycloneDx(
		scan,
		[
			{ name: "openai", version: "4.0.0", ecosystem: "npm", purl: "pkg:npm/openai@4.0.0", direct: true, file: "package-lock.json", aiComponent: true },
			{ name: "left-pad", version: "1.0.0", ecosystem: "npm", purl: null, direct: false, file: null, aiComponent: false },
			{ name: "left-pad", version: "1.0.0", ecosystem: "npm", purl: null, direct: false, file: "sub/package-lock.json", aiComponent: false },
		],
		[{ ruleId: "CVE-2026-0001", aliases: ["GHSA-x"], packageName: "openai", packageVersion: "4.0.0", fixedVersion: "4.0.1", severity: "CRITICAL", cvss: 9.8, cwe: ["CWE-1321", "NVD-CWE-Other"], title: "Bad", purl: null }],
		"00000000-0000-4000-8000-000000000000"
	);

	it("describes the scanned image", () => {
		expect(bom).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.5", serialNumber: "urn:uuid:00000000-0000-4000-8000-000000000000", version: 1 });
		expect(bom.metadata.component).toMatchObject({ type: "container", name: "ghcr.io/acme/orders:1" });
		expect(bom.metadata.component.properties).toContainEqual({ name: "shield360:commit", value: "abc1234" });
	});

	it("marks AI components and keeps bom-refs unique", () => {
		expect(bom.components[0]).toMatchObject({ "bom-ref": "pkg:npm/openai@4.0.0", purl: "pkg:npm/openai@4.0.0" });
		expect(bom.components[0].properties).toContainEqual({ name: "shield360:ai_component", value: "true" });
		expect(bom.components.map((c) => c["bom-ref"])).toEqual(["pkg:npm/openai@4.0.0", "npm:left-pad@1.0.0", "npm:left-pad@1.0.0#2"]);
		expect(bom.components[1].properties).not.toContainEqual({ name: "shield360:ai_component", value: "true" });
	});

	it("links each vulnerability to its component", () => {
		expect(bom.vulnerabilities[0]).toMatchObject({ id: "CVE-2026-0001", cwes: [1321], ratings: [{ severity: "critical", score: 9.8 }], affects: [{ ref: "pkg:npm/openai@4.0.0" }] });
	});
});
