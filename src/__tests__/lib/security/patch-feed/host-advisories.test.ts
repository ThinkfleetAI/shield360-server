/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — host-software advisories (host-advisories.json)
 * stay well formed until host matching reads them: CVE ids, half-open version
 * ranges, https references, and an Edge pack only where it exists and only
 * when a CVE is request-shaped.
 */
import hostAdvisories from "@/lib/security/patch-feed/host-advisories.json";
import rulePacks from "@/lib/platform/edge/rule-packs.json";
import { compareVersions } from "@/lib/security/rasp/advisories";

type HostCve = { id: string; requestShaped: boolean; why: string; mitigation: string };
type HostAdvisory = { id: string; ranges: [string, string][]; fixed: string[]; edgePack: string | null; cves: HostCve[]; references: string[]; notes: string };

const advisories = (hostAdvisories as unknown as { advisories: HostAdvisory[] }).advisories;
const packIds = new Set(rulePacks.packs.map((p) => p.id));

describe("host-advisories.json", () => {
	it.each(advisories.map((a) => [a.id, a]))("%s is well formed", (_id, a) => {
		expect(a.cves.length).toBeGreaterThan(0);
		for (const c of a.cves) {
			expect(c.id).toMatch(/^CVE-\d{4}-\d{4,7}$/);
			expect(c.why.length).toBeGreaterThan(20);
			expect(c.mitigation.length).toBeGreaterThan(5);
		}
		for (const [from, to] of a.ranges) expect(compareVersions(from, to)).toBeLessThan(0);
		// Each fixed version is the (exclusive) end of a range: it is not affected.
		for (const f of a.fixed) expect(a.ranges.some(([, to]) => to === f)).toBe(true);
		for (const r of a.references) expect(new URL(r).protocol).toBe("https:");
		if (a.edgePack !== null) {
			expect(packIds.has(a.edgePack)).toBe(true);
			expect(a.cves.some((c) => c.requestShaped)).toBe(true);
		}
	});

	it("NGINX2Root has no Edge pack: none of its five CVEs is request-shaped", () => {
		const n = advisories.find((a) => a.id === "NGINX2Root")!;
		expect(n.cves.map((c) => c.id).sort()).toEqual(["CVE-2026-113425", "CVE-2026-121810", "CVE-2026-123007", "CVE-2026-123633", "CVE-2026-123634"]);
		expect(n.cves.every((c) => !c.requestShaped)).toBe(true);
		expect(n.edgePack).toBeNull();
	});
});
