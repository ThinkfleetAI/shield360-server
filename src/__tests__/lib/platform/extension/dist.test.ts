/**
 * @jest-environment node
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import {
	EXTENSION_CRX,
	EXTENSION_ZIP,
	extensionSigningLogLine,
	extensionSigningProblem,
	fallbackExtensionId,
	findExtensionFile,
	isExtensionVersion,
	readExtensionRelease,
	resolveExtensionFile,
} from "@/lib/platform/extension/dist";

const ID = "abcdefghijklmnopabcdefghijklmnop";
let root: string;
let dist: string;

function release(json: unknown, files: string[] = [EXTENSION_ZIP]) {
	writeFileSync(join(dist, "extension.json"), typeof json === "string" ? json : JSON.stringify(json));
	for (const file of files) writeFileSync(join(dist, file), "PK");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "s360-ext-"));
	dist = join(root, "dist");
	mkdirSync(dist);
	process.env.SHIELD360_EXTENSION_DIST_DIR = dist;
	delete process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID;
	// Keep a source checkout's extension/release out of these tests.
	jest.spyOn(process, "cwd").mockReturnValue(join(root, "src", "client"));
});

afterEach(() => {
	jest.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
	delete process.env.SHIELD360_EXTENSION_DIST_DIR;
	delete process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID;
});

describe("readExtensionRelease", () => {
	it("reads a signed release", () => {
		release({ id: ID, version: "0.1.123", signed: true }, [EXTENSION_CRX, EXTENSION_ZIP]);
		expect(readExtensionRelease()).toEqual({
			id: ID,
			version: "0.1.123",
			signed: true,
			files: { crx: true, zip: true },
		});
	});

	it("reads an unsigned development release", () => {
		release({ id: null, version: "0.1.0", signed: false });
		expect(readExtensionRelease()).toEqual({
			id: null,
			version: "0.1.0",
			signed: false,
			files: { crx: false, zip: true },
		});
	});

	it("is null when the deployment has no release", () => {
		expect(readExtensionRelease()).toBeNull();
	});

	it("does not call a release signed when the .crx is missing", () => {
		release({ id: ID, version: "1.0", signed: true });
		expect(readExtensionRelease()?.signed).toBe(false);
	});

	it("uses NEXT_PUBLIC_SHIELD360_EXTENSION_ID only when the release names no ID", () => {
		const other = "ponmlkjihgfedcbaponmlkjihgfedcba";
		process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID = other;
		release({ id: null, version: "1.0", signed: false });
		expect(readExtensionRelease()?.id).toBe(other);

		release({ id: ID, version: "1.0", signed: false });
		expect(readExtensionRelease()?.id).toBe(ID);

		process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID = "not-an-id";
		expect(fallbackExtensionId()).toBeNull();
	});

	// Anything malformed is no release at all, so an unchecked ID or version
	// never reaches device policy or the update manifest.
	it.each([
		["invalid JSON", "{not json"],
		["an array", "[]"],
		["null", "null"],
		["an ID with capitals", JSON.stringify({ id: ID.toUpperCase(), version: "1.0", signed: true })],
		["an ID outside a-p", JSON.stringify({ id: "z".repeat(32), version: "1.0", signed: true })],
		["a short ID", JSON.stringify({ id: "abc", version: "1.0", signed: true })],
		["an ID with markup", JSON.stringify({ id: `${ID}"/><x`, version: "1.0", signed: true })],
		["no version", JSON.stringify({ id: ID, signed: true })],
		["a version with five parts", JSON.stringify({ id: ID, version: "1.2.3.4.5", signed: true })],
		["a version part over 65535", JSON.stringify({ id: ID, version: "1.65536", signed: true })],
		["a version with text", JSON.stringify({ id: ID, version: "1.0-beta", signed: true })],
		["signed as a string", JSON.stringify({ id: ID, version: "1.0", signed: "true" })],
	])("treats %s as unavailable", (_label, json) => {
		release(json, [EXTENSION_CRX, EXTENSION_ZIP]);
		expect(readExtensionRelease()).toBeNull();
		expect(resolveExtensionFile(EXTENSION_ZIP)).toBeNull();
	});
});

describe("isExtensionVersion", () => {
	it.each(["0", "1.0", "0.1.123", "65535.65535.65535.65535"])("accepts %s", (v) => {
		expect(isExtensionVersion(v)).toBe(true);
	});
	it.each(["", "1.", ".1", "01.0", "1.02", "65536", "1 .0", 1])("refuses %s", (v) => {
		expect(isExtensionVersion(v)).toBe(false);
	});
});

describe("file lookup", () => {
	it("serves only the two published names", () => {
		release({ id: ID, version: "1.0", signed: true }, [EXTENSION_CRX, EXTENSION_ZIP]);
		expect(resolveExtensionFile(EXTENSION_CRX)).toBe(join(dist, EXTENSION_CRX));
		expect(resolveExtensionFile(EXTENSION_ZIP)).toBe(join(dist, EXTENSION_ZIP));
		expect(resolveExtensionFile("extension.json")).toBeNull();
	});

	it("returns null for a published name this deployment does not have", () => {
		release({ id: null, version: "1.0", signed: false });
		expect(resolveExtensionFile(EXTENSION_CRX)).toBeNull();
	});

	it.each([
		"../../../etc/passwd",
		"..%2f..%2fetc%2fpasswd",
		"/etc/passwd",
		`${EXTENSION_CRX}/../extension.json`,
		`../dist/${EXTENSION_ZIP}`,
		`${EXTENSION_ZIP}\u0000.txt`,
	])("refuses %s", (name) => {
		release({ id: ID, version: "1.0", signed: true }, [EXTENSION_CRX, EXTENSION_ZIP]);
		writeFileSync(join(root, "secret"), "nope");
		expect(findExtensionFile(name)).toBeUndefined();
		expect(resolveExtensionFile(name)).toBeNull();
	});
});

// SHIELD: whether device management can force-install from this image, and
// the start-up log line that says so.
describe("extensionSigningProblem", () => {
	afterEach(() => {
		delete process.env.SHIELD360_EXTENSION_STORE_ID;
	});

	it("is null for a signed release with its .crx and ID", () => {
		release({ id: ID, version: "0.1.123", signed: true }, [EXTENSION_CRX, EXTENSION_ZIP]);
		expect(extensionSigningProblem()).toBeNull();
		expect(extensionSigningLogLine()).toEqual({ level: "info", message: expect.stringContaining(`signed .crx 0.1.123 (ID ${ID})`) });
	});

	it("names an unsigned build, and warns that force-install will fail", () => {
		release({ id: null, version: "0.1.0", signed: false });
		expect(extensionSigningProblem()).toBe("unsigned_build");
		const line = extensionSigningLogLine();
		expect(line.level).toBe("warn");
		expect(line.message).toMatch(/not signed/);
		expect(line.message).toMatch(/Force-installing it through Intune, Group Policy, Jamf or Google Admin will fail/);
	});

	it("names a signed release whose .crx is missing", () => {
		release({ id: ID, version: "0.1.0", signed: true }, [EXTENSION_ZIP]);
		expect(extensionSigningProblem()).toBe("crx_missing");
	});

	it("names a signed release whose ID is unknown", () => {
		release({ id: null, version: "0.1.0", signed: true }, [EXTENSION_CRX, EXTENSION_ZIP]);
		expect(extensionSigningProblem()).toBe("id_unknown");
		process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID = ID;
		expect(extensionSigningProblem()).toBeNull();
	});

	it("names an image without the extension", () => {
		expect(extensionSigningProblem()).toBe("not_bundled");
		release("{not json");
		expect(extensionSigningProblem()).toBe("not_bundled");
	});

	it("only informs when a Web Store listing stands in for the self-hosted copy", () => {
		release({ id: null, version: "0.1.0", signed: false });
		process.env.SHIELD360_EXTENSION_STORE_ID = "ponmlkjihgfedcbaponmlkjihgfedcba";
		expect(extensionSigningLogLine()).toMatchObject({ level: "info", message: expect.stringContaining("Chrome Web Store listing") });
	});
});
