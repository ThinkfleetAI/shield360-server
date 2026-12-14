/**
 * SHIELD: agent data gateway — masking keeps only what is useful and not
 * identifying; class suggestions come from column names; credential-like
 * tables are never offered for import.
 */
import { columnKind, importableTable, maskMethod, suggestClass } from "@/lib/platform/data-gateway/classify";
import { bucket, maskValue } from "@/lib/platform/data-gateway/mask";

describe("masking", () => {
	it.each([
		["jane.doe@acme.com", "email", "j•••@acme.com"],
		["+1 (555) 201-1234", "phone", "•••-•••-1234"],
		["4242 4242 4242 1234", "card", "****1234"],
		["900-12-3456", "national_id", "***-**-3456"],
		["Jane Doe", "name", "J••• D•••"],
		["Berlin", "partial", "B•••"],
		["no-at-sign", "email", "•••"],
	] as const)("%s as %s → %s", (value, method, expected) => {
		expect(maskValue(value, method)).toBe(expected);
	});

	it("bands numbers", () => {
		expect(maskValue(87_500, "bucket")).toBe("50k–100k");
		expect(maskValue("130000", "bucket")).toBe("100k–250k");
		expect(bucket(5)).toBe("0–10");
		expect(bucket(2_000_000)).toBe("1M+");
		expect(maskValue("abc", "bucket")).toBe("•••");
	});

	it("keeps empty values empty", () => {
		expect(maskValue(null, "email")).toBeNull();
		expect(maskValue("", "email")).toBe("");
	});
});

describe("class suggestions", () => {
	it.each([
		["email", "pii"],
		["phone_number", "pii"],
		["ssn", "pii"],
		["card_number", "financial"],
		["salary", "financial"],
		["home_address", "pii"],
		["password_hash", "secret"],
		["api_key", "secret"],
		["amount", "financial"],
		["region", "customer"],
		["order_id", "internal"],
	])("%s → %s", (name, expected) => {
		expect(suggestClass(name)).toBe(expected);
	});
});

describe("column kinds and mask methods", () => {
	it("reads ClickHouse types through their wrappers", () => {
		expect(columnKind("Nullable(LowCardinality(String))")).toBe("string");
		expect(columnKind("Decimal(18, 2)")).toBe("number");
		expect(columnKind("DateTime64(3)")).toBe("date");
		expect(columnKind("Map(String, String)")).toBe("unsupported");
		expect(columnKind("Array(String)")).toBe("unsupported");
	});

	it("chooses a method by name, then by kind", () => {
		expect(maskMethod("work_email", "string")).toBe("email");
		expect(maskMethod("salary", "number")).toBe("bucket");
		expect(maskMethod("full_name", "string")).toBe("name");
	});
});

describe("importable tables", () => {
	it("never offers credential stores", () => {
		expect(importableTable("customers")).toBe(true);
		expect(importableTable("shield360_vault")).toBe(false);
		expect(importableTable("api_keys")).toBe(false);
		expect(importableTable("user_sessions")).toBe(false);
		expect(importableTable("rollup_mv", "MaterializedView")).toBe(false);
	});
});
