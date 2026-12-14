// SHIELD: workspaces — whether the sidebar shows one workspace at a time.
//
// Read on the server at request time (the playground layout passes it down).
// On by default everywhere, self-hosted included (owner, 2026-11-13); set
// SHIELD360_WORKSPACES=off (or NEXT_PUBLIC_WORKSPACES=off, for builds that
// bake the flag in) to show the whole menu again. Needs navigation v2.

type Env = Record<string, string | undefined>;

const OFF = new Set(["0", "false", "off", "no"]);

const isOff = (value: string | undefined) => OFF.has((value || "").trim().toLowerCase());

export function workspacesEnabled(env: Env = process.env): boolean {
	return !isOff(env.SHIELD360_WORKSPACES) && !isOff(env.NEXT_PUBLIC_WORKSPACES);
}
