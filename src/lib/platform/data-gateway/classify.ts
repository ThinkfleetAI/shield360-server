import type { ColumnKind, DataClass, MaskMethod } from "./types";

// SHIELD: agent data gateway — what a column's name and type suggest.
//
// Suggestions only: an imported column carries the class its name suggests,
// marked unconfirmed, until an administrator confirms or changes it. A name
// that suggests nothing is "internal" — not released to anyone outside the
// default classes until someone says otherwise.

const RULES: { pattern: RegExp; dataClass: DataClass }[] = [
	// Credentials first: a column that looks like one is never released.
	{ pattern: /(password|passwd|secret|token|api_?key|private_?key|credential|hash|salt)/i, dataClass: "secret" },
	{ pattern: /(ssn|social_?security|national_?id|tax_?id|passport|driver_?licen[cs]e|dob|date_?of_?birth|birth_?date)/i, dataClass: "pii" },
	{ pattern: /(card|pan\b|iban|account_?number|routing|salary|wage|compensation|bonus|income|credit_?limit)/i, dataClass: "financial" },
	{ pattern: /(e_?mail|phone|mobile|fax|address|street|postcode|post_?code|zip|first_?name|last_?name|full_?name|surname|^name$|contact_?name|ip_?address|\bip\b|user_?agent|gender|ethnic)/i, dataClass: "pii" },
	{ pattern: /(amount|price|revenue|cost|total|balance|payment|invoice|lifetime_?value|ltv|discount|refund)/i, dataClass: "financial" },
	{ pattern: /(customer|client|company|account|tier|segment|region|country|city|plan)/i, dataClass: "customer" },
];

/** The class a column's name suggests. */
export function suggestClass(columnName: string): DataClass {
	const name = columnName.trim();
	for (const rule of RULES) if (rule.pattern.test(name)) return rule.dataClass;
	return "internal";
}

/** Strips Nullable(...) and LowCardinality(...) wrappers from a ClickHouse type. */
function baseType(type: string): string {
	let t = type.trim();
	for (;;) {
		const m = /^(Nullable|LowCardinality)\((.*)\)$/.exec(t);
		if (!m) return t;
		t = m[2].trim();
	}
}

/** How a column compares, masks and aggregates. Compound types are not offered. */
export function columnKind(type: string): ColumnKind {
	const t = baseType(type);
	if (/^(U?Int(8|16|32|64|128|256)|Float(32|64)|Decimal(32|64|128|256)?(\(.*\))?)$/.test(t)) return "number";
	if (/^(Date|Date32|DateTime(64)?(\(.*\))?)$/.test(t)) return "date";
	if (/^(Bool|Boolean)$/.test(t)) return "bool";
	if (/^(String|FixedString\(\d+\)|UUID|Enum(8|16)?\(.*\)|IPv4|IPv6)$/.test(t)) return "string";
	return "unsupported";
}

/** How a masked value of this column is shown. */
export function maskMethod(columnName: string, kind: ColumnKind): MaskMethod {
	const name = columnName.toLowerCase();
	if (/e_?mail/.test(name)) return "email";
	if (/(phone|mobile|fax)/.test(name)) return "phone";
	if (/(card|pan\b|iban|account_?number)/.test(name)) return "card";
	if (/(ssn|social_?security|national_?id|tax_?id|passport)/.test(name)) return "national_id";
	if (kind === "number") return "bucket";
	if (/(name|surname)/.test(name)) return "name";
	return "partial";
}

/**
 * Tables never offered for import: Shield360's own credential and secret
 * stores, and anything named like one. An administrator cannot bring them
 * into the dictionary by mistake.
 */
const EXCLUDED_TABLES = /(vault|secret|credential|password|token|api_?key|session)/i;

export function importableTable(name: string, engine = ""): boolean {
	if (EXCLUDED_TABLES.test(name)) return false;
	if (/^\.inner/.test(name)) return false;
	if (/MaterializedView/i.test(engine)) return false;
	return true;
}
