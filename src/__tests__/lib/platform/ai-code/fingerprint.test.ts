import { FINGERPRINT_ALGO_V1, isKnownFingerprintAlgo, lineFingerprint, normalizeLine } from "@/lib/platform/ai-code/fingerprint";

// The hook (Go) and the server (this) must produce the same fingerprint for
// the same line, or nothing ever matches. These vectors are the same ones the
// Go tests pin, computed independently with sha256sum.

describe("line fingerprints", () => {
	it("pins the algorithm version the hook stamps", () => {
		expect(FINGERPRINT_ALGO_V1).toBe("sha256-16/ws/v1");
		expect(isKnownFingerprintAlgo(FINGERPRINT_ALGO_V1)).toBe(true);
		expect(isKnownFingerprintAlgo("")).toBe(true);
		expect(isKnownFingerprintAlgo("sha1-8/v0")).toBe(false);
	});

	it.each([
		["const total = items.reduce((a, b) => a + b, 0);", "dcf84a5cc591ed95"],
		["users = User.objects.all()[:100]", "f9ad9fac0dc389a8"],
	])("matches the Go implementation for %s", (line, expected) => {
		expect(lineFingerprint(line)).toBe(expected);
		expect(lineFingerprint(`\t  ${line}   `)).toBe(expected);
	});

	it("collapses internal whitespace the way the hook does", () => {
		expect(normalizeLine("\tconst   a =\t1;  ")).toBe("const a = 1;");
		expect(lineFingerprint("const   a =\t1;")).toBe(lineFingerprint("const a = 1;"));
	});

	it("skips the lines that would only ever produce noise", () => {
		expect(normalizeLine("}")).toBeNull();
		expect(normalizeLine("})();")).toBeNull();
		expect(normalizeLine("   ")).toBeNull();
		expect(normalizeLine("ab")).toBeNull();
		expect(lineFingerprint("}")).toBeNull();
	});
});
