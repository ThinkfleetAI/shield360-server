// SHIELD: licensing — whether this deployment needs a licence at all.
// Kept free of node-only imports so any wrapper can ask it synchronously.

type Env = Record<string, string | undefined>;

/** True only with SHIELD360_DEPLOYMENT=self-hosted, and never in the hosted edition. */
export function licenseRequired(env: Env = process.env): boolean {
	// Belt and braces: the hosted edition never enforces a licence.
	if ((env.SHIELD360_EDITION || "").trim() === "cloud") return false;
	return (env.SHIELD360_DEPLOYMENT || "").trim() === "self-hosted";
}
