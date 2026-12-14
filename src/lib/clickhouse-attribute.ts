// SHIELD: "this span has attribute X" in a form the table's indexes can use.
//
// otel_traces keeps a bloom filter over mapKeys(SpanAttributes) and
// mapKeys(ResourceAttributes). `notEmpty(SpanAttributes['k'])` cannot use it,
// so every granule in the window is read, map and all; `mapContains(...)` can,
// so granules where no span has the key are skipped before anything is read.
// Measured on production (2026-11-14): the raw hour edge of a one-day cost
// read went from 123 granules to 1, and from 315 ms to 76 ms on an idle server.
//
// mapContains is implied by notEmpty (a missing key reads as ""), so adding it
// never changes which rows match.

const MAP_LOOKUP = /^(SpanAttributes|ResourceAttributes)\['((?:[^'\\]|\\.)*)'\]$/;

/** `notEmpty(expr)`, with an index-friendly key check first when `expr` is a plain map lookup. */
export function attributeNotEmptySql(expr: string): string {
	const match = MAP_LOOKUP.exec(expr);
	if (!match) return `notEmpty(${expr})`;
	return `(mapContains(${match[1]}, '${match[2]}') AND notEmpty(${expr}))`;
}

// SHIELD: unified explore — the same for an equality filter. otel_logs keeps
// the same bloom filters over mapKeys(LogAttributes) and
// mapKeys(ResourceAttributes). A missing key reads as "", which a non-empty
// value never equals, so the key check never changes which rows match.
const ATTRIBUTE_MAPS = new Set(["SpanAttributes", "ResourceAttributes", "LogAttributes", "ScopeAttributes", "Attributes"]);

/**
 * `map['key'] = 'value'`, the key check first. `quotedKey` and `quotedValue`
 * are already-escaped SQL string literals (or bound parameters such as
 * `{k:String}`); an empty value keeps the plain comparison.
 */
export function attributeEqualsSql(map: string, quotedKey: string, quotedValue: string, valueIsEmpty = false): string {
	if (!ATTRIBUTE_MAPS.has(map)) throw new Error(`not an attribute map: ${map}`);
	const compare = `${map}[${quotedKey}] = ${quotedValue}`;
	return valueIsEmpty ? compare : `(mapContains(${map}, ${quotedKey}) AND ${compare})`;
}
