// SHIELD: navigation v2 — whether the seven-group sidebar is on.
//
// Read on the server at request time (the playground layout passes it down).
// On by default everywhere, self-hosted included; set SHIELD360_NAV_V2=false
// (or NEXT_PUBLIC_NAV_V2=false, for builds that bake the flag in) to fall back
// to the v1 sidebar while it is still kept.

type Env = Record<string, string | undefined>;

const OFF = new Set(["0", "false", "off", "no"]);

const isOff = (value: string | undefined) => OFF.has((value || "").trim().toLowerCase());

export function navV2Enabled(env: Env = process.env): boolean {
	return !isOff(env.SHIELD360_NAV_V2) && !isOff(env.NEXT_PUBLIC_NAV_V2);
}
