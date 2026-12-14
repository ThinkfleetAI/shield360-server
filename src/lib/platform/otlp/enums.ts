import { protoRoot } from "./root";

// OTLP enums arrive three ways: as numbers (OTLP/JSON, per the spec), as
// numeric strings, or as names such as SPAN_KIND_SERVER (proto3 JSON, and
// what the protobuf decoder produces). Every one of them resolves to the
// number the exporter would have stored.

export function enumNumber(enumName: string, value: unknown): number {
	if (typeof value === "number") return Number.isFinite(value) ? value : 0;
	if (typeof value !== "string" || !value) return 0;
	if (/^-?\d+$/.test(value)) return Number(value);
	try {
		const values = protoRoot().lookupEnum(enumName).values;
		return typeof values[value] === "number" ? values[value] : 0;
	} catch {
		return 0;
	}
}
