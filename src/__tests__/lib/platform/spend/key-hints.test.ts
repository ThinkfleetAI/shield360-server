/**
 * @jest-environment node
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
	familyOf,
	hintHash,
	KEY_HASHES_SQL,
	keyHintToken,
	matchKeys,
	normaliseKeyPrints,
	parseKeyPrints,
	shapeHash,
	vendorHintHashes,
} from "@/lib/platform/spend/key-hints";

type Vector = { provider: string; family: string; last4: string; vendorHint: string; hintHash: string; shapeHash: string; vendorShapeHash: string };

// Shared with the Go collector (cli/internal/collector/keyprint): the
// collector's hashes of a key must be the platform's hashes of the hint the
// vendor lists for it.
const vectors = JSON.parse(
	readFileSync(join(__dirname, "../../../../../../../cli/internal/collector/keyprint/testdata/hint-hashes.json"), "utf8")
) as { key: string; cases: Vector[] };

describe("key hint hashes", () => {
	it("match the collector's vectors, from the parts and from the vendor's hint", () => {
		expect(vectors.cases.length).toBeGreaterThanOrEqual(5);
		for (const c of vectors.cases) {
			expect(hintHash(vectors.key, c.provider, c.last4)).toBe(c.hintHash);
			expect(shapeHash(vectors.key, c.provider, c.family, c.last4)).toBe(c.shapeHash);
			expect(vendorHintHashes(vectors.key, c.provider, c.vendorHint)).toEqual({ hintHash: c.hintHash, shapeHash: c.vendorShapeHash });
		}
	});

	it("are nothing without the tenant's key: no unkeyed hash of four characters", () => {
		const hint = vectors.cases[0].vendorHint;
		expect(vendorHintHashes("", "anthropic", hint)).toEqual({ hintHash: "", shapeHash: "" });
		expect(hintHash(undefined, "anthropic", "iAAA")).toBe("");
		expect(normaliseKeyPrints(JSON.stringify([{ provider: "anthropic", hint, last4: "igAA" }]), "")).toBe("");
	});

	it("differ between tenants", () => {
		const hint = vectors.cases[0].vendorHint;
		expect(vendorHintHashes("tenant-a", "anthropic", hint).hintHash).not.toBe(vendorHintHashes("tenant-b", "anthropic", hint).hintHash);
	});

	it("refuse a hint too short to have four trailing characters", () => {
		expect(vendorHintHashes("k", "openai", "sk-...ab")).toEqual({ hintHash: "", shapeHash: "" });
		expect(vendorHintHashes("k", "openai", "")).toEqual({ hintHash: "", shapeHash: "" });
	});

	it("read the family from the longest known prefix", () => {
		expect(familyOf("sk-ant-api03-R2D")).toBe("sk-ant-api03-");
		expect(familyOf("sk-abc")).toBe("sk-");
		expect(familyOf("AIz")).toBe("");
	});
});

describe("key prints", () => {
	const hashed = { provider: "openai", variable: "OPENAI_API_KEY", hintHash: "0123456789abcdef", shapeHash: "fedcba9876543210" };

	it("parse hashed prints and ignore what older collectors sent", () => {
		const raw = JSON.stringify([hashed, { provider: "openai", hint: "sk-" + "abc...WXYZ", last4: "WXYZ" }, { hintHash: "not-a-hash" }]);
		expect(parseKeyPrints(raw)).toEqual([hashed]);
		expect(parseKeyPrints("not json")).toEqual([]);
		expect(parseKeyPrints("")).toEqual([]);
	});

	it("show as a fingerprint token, never characters", () => {
		expect(keyHintToken(hashed.hintHash)).toBe("[key_hint:fp_01234567]");
		expect(keyHintToken("")).toBe("[key_hint]");
		expect(keyHintToken("sk-abc")).toBe("[key_hint]");
	});

	it("are normalized on ingest to hashes only, whatever else a print carries", () => {
		const out = normaliseKeyPrints(JSON.stringify([{ ...hashed, hint: "sk-" + "abc...WXYZ", last4: "WXYZ", extra: "x" }]), "k");
		expect(JSON.parse(out)).toEqual([hashed]);
		expect(out).not.toContain("WXYZ");
	});
});

describe("matchKeys", () => {
	const K = "tenant-key";
	const listed = (id: string, hint: string, provider = "openai") => ({ id, ...vendorHintHashes(K, provider, hint) });

	it("matches on the hint hash", () => {
		const a = listed("a", "sk-" + "abc...WXYZ");
		const b = listed("b", "sk-" + "abc...QQQQ");
		const seen = { ...vendorHintHashes(K, "openai", "sk-" + "xyz...WXYZ") };
		const out = matchKeys([a, b], [seen]);
		expect(out.get(a)).toEqual([seen]);
		expect(out.get(b)).toBeUndefined();
	});

	it("does not match the same tail at another provider", () => {
		const a = listed("a", "sk-" + "abc...WXYZ", "openai");
		expect(matchKeys([a], [vendorHintHashes(K, "anthropic", "sk-ant-api03-" + "abc...WXYZ")]).size).toBe(0);
	});

	it("breaks a tie between two listed keys with the shape hash", () => {
		const plain = listed("plain", "sk-" + "abc...WXYZ");
		const project = listed("project", "sk-proj-" + "abc...WXYZ");
		const seen = vendorHintHashes(K, "openai", "sk-proj-" + "zzz...WXYZ");
		const out = matchKeys([plain, project], [seen]);
		expect(out.get(project)).toEqual([seen]);
		expect(out.get(plain)).toBeUndefined();
	});

	it("matches every tied key when the shape cannot tell them apart", () => {
		const a = listed("a", "...WXYZ");
		const b = listed("b", "...WXYZ");
		const out = matchKeys([a, b], [vendorHintHashes(K, "openai", "sk-" + "abc...WXYZ")]);
		expect(out.size).toBe(2);
	});

	it("never matches an unhashed key", () => {
		expect(matchKeys([{ hintHash: "", shapeHash: "" }], [{ hintHash: "", shapeHash: "" }]).size).toBe(0);
	});
});

describe("KEY_HASHES_SQL", () => {
	it("reads hint hashes out of the JSON, never splitting the raw text", () => {
		const sql = KEY_HASHES_SQL();
		expect(sql).toContain("JSONExtractString(x, 'hintHash')");
		expect(sql).not.toContain("splitByChar");
	});
});
