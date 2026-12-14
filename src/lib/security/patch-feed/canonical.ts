// SHIELD: virtual patching — canonical JSON for the feed signature: object
// keys sorted, no whitespace, undefined members left out. The same function
// as lib/platform/ai-code/attestation.ts canonicalJson, kept here so the
// feed has no heavy imports; scripts/patch-feed/sign.mjs has a copy, and a
// test signs with the script and verifies here, so the two cannot drift.
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}
