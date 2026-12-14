// SHIELD: agent passports — reads what a passport says without checking it,
// for the public check page (/verify/agent). Runs in the browser: nothing here
// verifies a signature, so every field it returns is a claim until the issuer's
// verify endpoint says the passport is valid.

export type PassportPeek = {
	iss: string | null;
	aud: string | null;
	issuedAt: Date | null;
	expiresAt: Date | null;
	agentName: string | null;
	agentStatus: string | null;
	operatorName: string | null;
	operatorDomain: string | null;
	assurance: string | null;
	scopes: string[];
};

const MAX_PASSPORT_CHARS = 16 * 1024;
const MAX_TEXT = 200;

function base64urlJson(part: string): Record<string, unknown> | null {
	if (!/^[A-Za-z0-9_-]+$/.test(part)) return null;
	try {
		const b64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
		const binary = atob(b64);
		const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
		const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
		return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_TEXT) : null);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const time = (v: unknown): Date | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(v * 1000) : null);

/** The passport as pasted: the header's value, with or without a "Shield360-Agent:" prefix. */
export function passportFromInput(input: string): string {
	return input.trim().replace(/^shield360-agent\s*:\s*/i, "").trim();
}

/** What a Shield360 agent passport claims, or null when it is not one. */
export function peekPassport(input: string): PassportPeek | null {
	const token = passportFromInput(input);
	if (!token || token.length > MAX_PASSPORT_CHARS) return null;
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	const header = base64urlJson(parts[0]);
	const claims = base64urlJson(parts[1]);
	if (!header || !claims || header.typ !== "shield360-agent+jwt") return null;
	const agent = record(claims.agent);
	const operator = record(claims.operator);
	const act = record(claims.act);
	const scope = text(claims.scope);
	return {
		iss: text(claims.iss),
		aud: text(claims.aud),
		issuedAt: time(claims.iat),
		expiresAt: time(claims.exp),
		agentName: text(agent.name),
		agentStatus: text(agent.status),
		operatorName: text(operator.name),
		operatorDomain: text(operator.domain),
		assurance: text(act.assurance),
		scopes: scope ? scope.split(/\s+/).slice(0, 50) : [],
	};
}
