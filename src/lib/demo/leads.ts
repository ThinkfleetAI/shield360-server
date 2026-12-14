import { createHash, randomBytes } from "crypto";

// SHIELD: gated demo.
//
// The demo organisation is shown to people who asked through the form on
// shield360.ai, not to anyone who opens /demo. The form posts here, the lead is
// kept, and the visitor gets a demo pass: a link that signs them in to the
// read-only demo organisation until it expires. The pass is the credential the
// demo sign-in provider checks (lib/demo/sign-in.ts), so it cannot be skipped
// by calling the provider directly. Only its hash is stored.
//
// Off unless SHIELD360_DEMO_GATED=1: until then /demo stays open as it was.

type Env = Record<string, string | undefined>;

export const DEMO_ROLES = ["security", "compliance", "developer", "cost", "other"] as const;
export type DemoRole = (typeof DEMO_ROLES)[number];

export type DemoLeadInput = {
	name: string;
	email: string;
	company: string;
	role: DemoRole;
	teamSize: string | null;
	source: string | null;
};

export type LeadParse = { ok: true; value: DemoLeadInput } | { ok: false; reason: "invalid" | "work-email" | "consent" | "spam" };

const DEFAULT_PASS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function demoGated(env: Env = process.env): boolean {
	return env.SHIELD360_DEMO_GATED === "1";
}

/** The form visitors are sent to without a pass. */
export function demoGateUrl(env: Env = process.env): string {
	return env.SHIELD360_DEMO_GATE_URL || "https://shield360.ai/demo.html";
}

/** Sites allowed to post the form from a browser. */
export function demoLeadOrigins(env: Env = process.env): string[] {
	return (env.SHIELD360_DEMO_LEAD_ORIGINS || "https://shield360.ai,https://www.shield360.ai")
		.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean);
}

/** Who is told about each lead. Unset: nobody is emailed, the lead is still kept. */
export function demoLeadRecipients(env: Env = process.env): string[] {
	return (env.SHIELD360_DEMO_LEADS_TO || "")
		.split(",")
		.map((address) => address.trim())
		.filter(Boolean);
}

export function passDays(env: Env = process.env): number {
	const days = Number(env.SHIELD360_DEMO_PASS_DAYS);
	return Number.isInteger(days) && days > 0 && days <= 90 ? days : DEFAULT_PASS_DAYS;
}

// Mailbox providers anyone can sign up to. Not exhaustive: it keeps out the
// casual personal address, which is what asking for a work email is for.
const PERSONAL_DOMAINS = new Set([
	"gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com",
	"hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "msn.com", "icloud.com", "me.com",
	"mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net",
	"mail.com", "yandex.com", "yandex.ru", "zohomail.com", "qq.com", "163.com", "126.com",
	"tutanota.com", "tuta.io", "fastmail.com", "hey.com", "mailinator.com", "guerrillamail.com",
	"10minutemail.com", "temp-mail.org", "sharklasers.com", "yopmail.com",
]);

const EMAIL = /^[^\s@<>()[\],;:"]{1,64}@([a-z0-9-]{1,63}\.)+[a-z]{2,24}$/i;

export function isWorkEmail(email: string): boolean {
	if (!EMAIL.test(email)) return false;
	const domain = email.split("@")[1]!.toLowerCase();
	return !PERSONAL_DOMAINS.has(domain);
}

/** A form field as kept: one line, no control characters, at most `max` long; null otherwise. */
export function leadText(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	// No control characters: these go into an email and a dashboard.
	const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
	return cleaned && cleaned.length <= max ? cleaned : null;
}

/** Checks what the form sent. Unknown fields are ignored. */
export function parseDemoLead(body: unknown): LeadParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, reason: "invalid" };
	const input = body as Record<string, unknown>;
	// A field people never see: a bot that fills every input fills this too.
	if (typeof input.website === "string" && input.website.trim()) return { ok: false, reason: "spam" };
	if (input.consent !== true) return { ok: false, reason: "consent" };

	const name = leadText(input.name, 120);
	const email = leadText(input.email, 254)?.toLowerCase() ?? null;
	const company = leadText(input.company, 160);
	const role = typeof input.role === "string" && (DEMO_ROLES as readonly string[]).includes(input.role) ? (input.role as DemoRole) : null;
	if (!name || !email || !company || !role) return { ok: false, reason: "invalid" };
	if (!isWorkEmail(email)) return { ok: false, reason: "work-email" };

	return {
		ok: true,
		value: {
			name,
			email,
			company,
			role,
			teamSize: input.teamSize === undefined || input.teamSize === "" ? null : leadText(input.teamSize, 40),
			source: input.source === undefined || input.source === "" ? null : leadText(input.source, 200),
		},
	};
}

export function hashPass(pass: string): string {
	return createHash("sha256").update(pass).digest("hex");
}

/** Keeps the lead and returns its pass. The pass itself is never stored. */
export async function createDemoLead(input: DemoLeadInput, env: Env = process.env, now = new Date()) {
	const prisma = (await import("@/lib/prisma")).default;
	const pass = randomBytes(24).toString("base64url");
	const lead = await prisma.demoLead.create({
		data: {
			...input,
			passHash: hashPass(pass),
			expiresAt: new Date(now.getTime() + passDays(env) * DAY_MS),
			consentAt: now,
		},
		select: { id: true, expiresAt: true },
	});
	return { id: lead.id, pass, expiresAt: lead.expiresAt };
}

/** The link that signs the visitor in to the demo. */
export function demoLink(pass: string, appUrl: string): string {
	return `${appUrl.replace(/\/$/, "")}/demo?pass=${encodeURIComponent(pass)}`;
}

const PASS = /^[A-Za-z0-9_-]{16,128}$/;

/** Whether a pass is valid and unexpired, without recording a visit (a returning viewer's tour). */
export async function demoPassValid(pass: unknown, now = new Date()): Promise<boolean> {
	if (typeof pass !== "string" || !PASS.test(pass)) return false;
	const prisma = (await import("@/lib/prisma")).default;
	const lead = await prisma.demoLead.findUnique({ where: { passHash: hashPass(pass) }, select: { expiresAt: true } });
	return Boolean(lead && lead.expiresAt > now);
}

/**
 * The lead a pass belongs to, if it is valid and unexpired, recording the
 * visit. Null for anything else.
 */
export async function redeemDemoPass(pass: unknown, now = new Date()): Promise<{ id: string } | null> {
	if (typeof pass !== "string" || !PASS.test(pass)) return null;
	const prisma = (await import("@/lib/prisma")).default;
	const lead = await prisma.demoLead.findUnique({
		where: { passHash: hashPass(pass) },
		select: { id: true, expiresAt: true, firstVisitAt: true },
	});
	if (!lead || lead.expiresAt <= now) return null;
	await prisma.demoLead.update({
		where: { id: lead.id },
		data: { visits: { increment: 1 }, lastVisitAt: now, ...(lead.firstVisitAt ? {} : { firstVisitAt: now }) },
	});
	return { id: lead.id };
}
