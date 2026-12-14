import { isWorkEmail, leadText } from "@/lib/demo/leads";

// SHIELD: compliance toolkit.
//
// The NAIC and ISO/IEC 42001 toolkits are downloaded from shield360.ai after
// the visitor leaves a name, a work email, a company and a role. The form posts
// to /api/toolkit/leads; the lead is kept and the answer carries short-lived
// signed links to the files (lib/toolkit/files.ts). Same rules as the gated
// demo's form (lib/demo/leads.ts): work email, consent, a honeypot field.

type Env = Record<string, string | undefined>;

export const TOOLKIT_ROLES = ["compliance", "risk", "legal", "security", "actuarial", "it", "consultant", "other"] as const;
export type ToolkitRole = (typeof TOOLKIT_ROLES)[number];

export const TOOLKITS = ["naic", "iso-42001"] as const;
export type Toolkit = (typeof TOOLKITS)[number];

/** What the form may ask for: one kit or both. */
export const TOOLKIT_CHOICES = ["naic", "iso-42001", "both"] as const;

export type ToolkitLeadInput = {
	name: string;
	email: string;
	company: string;
	role: ToolkitRole;
	kits: Toolkit[];
	source: string | null;
};

export type ToolkitLeadParse =
	| { ok: true; value: ToolkitLeadInput }
	| { ok: false; reason: "invalid" | "work-email" | "consent" | "spam" };

const DEFAULT_PER_HOUR = 5;

export function toolkitLeadsPerHour(env: Env = process.env): number {
	const n = Number(env.SHIELD360_TOOLKIT_LEADS_PER_IP_PER_HOUR);
	return Number.isInteger(n) && n > 0 ? n : DEFAULT_PER_HOUR;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
	typeof value === "string" && (list as readonly string[]).includes(value);

/** Checks what the form sent. Unknown fields are ignored. */
export function parseToolkitLead(body: unknown): ToolkitLeadParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "invalid" };
	const input = body as Record<string, unknown>;
	// A field people never see: a bot that fills every input fills this too.
	if (typeof input.website === "string" && input.website.trim()) return { ok: false, reason: "spam" };

	const name = leadText(input.name, 120);
	const email = leadText(input.email, 254)?.toLowerCase() ?? null;
	const company = leadText(input.company, 160);
	if (!name || !email || !company || !oneOf(TOOLKIT_ROLES, input.role) || !oneOf(TOOLKIT_CHOICES, input.kit)) {
		return { ok: false, reason: "invalid" };
	}
	if (input.consent !== true) return { ok: false, reason: "consent" };
	if (!isWorkEmail(email)) return { ok: false, reason: "work-email" };

	return {
		ok: true,
		value: {
			name,
			email,
			company,
			role: input.role,
			kits: input.kit === "both" ? [...TOOLKITS] : [input.kit],
			source: input.source === undefined || input.source === "" ? null : leadText(input.source, 200),
		},
	};
}

/** Keeps the lead. */
export async function createToolkitLead(input: ToolkitLeadInput, now = new Date()) {
	const prisma = (await import("@/lib/prisma")).default;
	return prisma.toolkitLead.create({ data: { ...input, consentAt: now }, select: { id: true } });
}
