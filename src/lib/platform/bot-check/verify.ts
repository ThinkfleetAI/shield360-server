import { Prisma } from "@prisma/client";
import { verifySolution } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { chargeBotCheckVerification } from "@/lib/billing/bot-check";
import { emailReputation } from "@/lib/email-reputation";
import prisma from "@/lib/prisma";
import { parseCidr } from "@/lib/security/rasp/rule-expr";
import { consoleLog } from "@/utils/log";
import { BOT_CHECK_ALGORITHM, type ChallengeData } from "./challenge";
import { hostAllowed } from "./hostnames";
import { challengeKey, hashSecret, hashesEqual, isSecret, sha256Hex, visitorHash } from "./keys";
import { checkAgent, decideVerdict, denyListed } from "./signals";
import { BOT_CHECK_ERRORS as E, BOT_CHECK_LIMITS, BOT_CHECK_NOTE_SIGNALS, BOT_CHECK_BOT_SIGNALS, isScope, type BotCheckSignal, type BotCheckVerdict } from "./types";
import { addressLocked, chargeSite, chargeUnauthenticated, type VerifyLimit } from "./verify-limits";

// SHIELD: Shield360 Bot Check — siteverify. Every path that is not a complete
// pass answers success: false; a fault answers internal-error and never lets a
// token through. Spending the token is the insert of the check's own event
// row: the unique index decides, so two pods racing with one token get one
// pass, and nothing can pass without being recorded.
//
// A token issued with a scope answers with it, and the caller may send the
// scope it expects: a token for another tenant is then refused as
// invalid-input-response. Repeated failures count per (site, scope). A token
// without a scope is checked, counted and answered exactly as before.
//
// The caller may also send the `email` the visitor typed: a passing check then
// answers with its reputation (`email`: disposable, no_mx, free_provider, …)
// so the site can refuse throwaway sign-ups. Advisory: it never changes
// success or the verdict, it is part of the same charged check, and the
// address is neither stored nor logged.

export type SiteverifyInput = { secret?: unknown; response?: unknown; remoteip?: unknown; agent_passport?: unknown; scope?: unknown; email?: unknown };

/** What the optional `email` says about the visitor. Flags only; the site decides. */
export type SiteverifyEmail = {
	domain: string | null;
	/** Not an address, or an IP literal. */
	invalid: boolean;
	/** A throwaway inbox service, or a subdomain of one. */
	disposable: boolean;
	/** The domain has no MX, A or AAAA record (or a null MX). */
	no_mx: boolean;
	/** Gmail, Outlook, Yahoo, iCloud, Proton and similar: real people use these. */
	free_provider: boolean;
	/** DNS could not answer, so no_mx is false without being known. */
	dns_unavailable: boolean;
};

/** Who is calling, for the rate limits: the address the request came from, when one can be believed. */
export type SiteverifyCaller = { address: string | null };

export type SiteverifyBody = {
	success: boolean;
	"error-codes": string[];
	challenge_ts: string;
	hostname: string;
	verdict: BotCheckVerdict;
	agent: string | null;
	/** The token's scope; present only when it has one. */
	scope?: string;
	/** Present when the caller sent `email` and the check passed its token checks. */
	email?: SiteverifyEmail;
};

export type SiteverifyAnswer = { status: number; body: SiteverifyBody; retryAfter?: number };

export const refused = (codes: string[], status = 200, more: Partial<SiteverifyBody> = {}): SiteverifyAnswer => ({
	status,
	body: { success: false, "error-codes": codes, challenge_ts: "", hostname: "", verdict: "unknown", agent: null, ...more },
});

type Site = { id: string; databaseConfigId: string; publicKey: string; secretHash: string; hostnames: string[]; mode: string; highVolume: boolean };

/** A rate limit's answer: internal-error with status 429, which callers read as "could not judge". */
export const limited = (limit: Exclude<VerifyLimit, { allowed: true }>): SiteverifyAnswer => ({ ...refused([E.internal], 429), retryAfter: limit.retryAfter });
type Token = { challenge: { parameters: { algorithm: string; expiresAt?: number; data?: Record<string, unknown> }; signature: string }; solution: { counter: number; derivedKey: string }; widget: boolean; automation: boolean };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** The widget's token: base64url JSON of the challenge, the solution and its advisory report. Null when it is not one. */
export function parseToken(response: string): Token | null {
	if (response.length > BOT_CHECK_LIMITS.responseChars || !/^[A-Za-z0-9_-]+$/.test(response)) return null;
	try {
		const raw: unknown = JSON.parse(Buffer.from(response, "base64url").toString("utf8"));
		if (!isObject(raw) || !isObject(raw.challenge) || !isObject(raw.solution)) return null;
		const { parameters, signature } = raw.challenge;
		const { counter, derivedKey: key } = raw.solution;
		if (!isObject(parameters) || typeof signature !== "string" || typeof counter !== "number" || typeof key !== "string") return null;
		if (typeof parameters.algorithm !== "string" || !isObject(parameters.data)) return null;
		const client = isObject(raw.client) ? raw.client : null;
		return {
			challenge: { parameters: parameters as Token["challenge"]["parameters"], signature },
			solution: { counter, derivedKey: key },
			widget: client !== null,
			automation: client?.automation === true,
		};
	} catch {
		return null;
	}
}

/** The data of a challenge whose signature has been checked. */
function signedData(token: Token): ChallengeData | null {
	const d = token.challenge.parameters.data;
	if (!d || typeof d.sk !== "string" || typeof d.h !== "string" || typeof d.ts !== "number") return null;
	// A scope the server signed is valid by construction; anything else in that place is not a scope.
	if (d.sc !== undefined && !isScope(d.sc)) return null;
	return { sk: d.sk, h: d.h, ts: d.ts, s: typeof d.s === "string" ? d.s : "", v: typeof d.v === "string" ? d.v : "", a: typeof d.a === "string" ? d.a : "", p: typeof d.p === "string" ? d.p : "", u: d.u === true, ...(d.sc ? { sc: d.sc } : {}) };
}

function knownSignals(list: string): BotCheckSignal[] {
	const known: readonly string[] = [...BOT_CHECK_BOT_SIGNALS, ...BOT_CHECK_NOTE_SIGNALS];
	return list.split(",").filter((code): code is BotCheckSignal => known.includes(code));
}

const validAddress = (value: unknown): value is string => typeof value === "string" && value.length <= 45 && !value.includes("/") && parseCidr(value) !== null;

/** Failures of one visitor on one site, or within one scope of it when the token has one. */
async function repeatedFailures(siteId: string, visitor: string, scope: string | null, now: Date): Promise<boolean> {
	const failures = await prisma.botCheckEvent.count({
		where: { siteId, visitorHash: visitor, success: false, ...(scope ? { scope } : {}), createdAt: { gte: new Date(now.getTime() - BOT_CHECK_LIMITS.failureWindowMinutes * 60_000) } },
	});
	return failures >= BOT_CHECK_LIMITS.failures;
}

/** Records a refused check. The answer is already no, so a lost row costs only a line in the log. */
async function recordRefusal(site: Site, codes: string[], hostname: string, visitor: string | null, scope: string | null, signals: string[] = []): Promise<void> {
	try {
		await prisma.botCheckEvent.create({
			data: { siteId: site.id, databaseConfigId: site.databaseConfigId, success: false, verdict: "unknown", errorCodes: codes, signals, hostname, visitorHash: visitor, scope },
		});
	} catch (err) {
		consoleLog(`Bot check event not recorded: ${err instanceof Error ? err.name : "error"}`);
	}
}

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** A body siteverify could not read: charged to the caller's address like a wrong secret. */
export async function unreadable(caller: SiteverifyCaller): Promise<SiteverifyAnswer> {
	const locked = addressLocked(caller.address);
	if (!locked.allowed) return limited(locked);
	const charged = await chargeUnauthenticated(caller.address);
	return charged.allowed ? refused([E.badRequest], 400) : limited(charged);
}

/** A refusal for a call that proved nothing, unless it is one too many for its address. */
async function unauthenticated(caller: SiteverifyCaller, code: string): Promise<SiteverifyAnswer> {
	const charged = await chargeUnauthenticated(caller.address);
	return charged.allowed ? refused([code]) : limited(charged);
}

export async function siteverify(input: SiteverifyInput, now = new Date(), caller: SiteverifyCaller = { address: null }): Promise<SiteverifyAnswer> {
	try {
		const locked = addressLocked(caller.address, now.getTime());
		if (!locked.allowed) return limited(locked);
		if (input.secret === undefined || input.secret === null || input.secret === "") return await unauthenticated(caller, E.missingSecret);
		if (!isSecret(input.secret)) return await unauthenticated(caller, E.invalidSecret);
		// The caller's own server sends this, so a malformed one is a bad request, not a visitor's failure.
		if (input.scope !== undefined && input.scope !== null && input.scope !== "" && !isScope(input.scope)) return refused([E.badRequest], 400);
		const expectedScope = isScope(input.scope) ? input.scope : null;
		// Also the caller's own server: anything but a string is a bad request. An empty one is no email.
		if (input.email !== undefined && input.email !== null && typeof input.email !== "string") return refused([E.badRequest], 400);
		const email = typeof input.email === "string" && input.email.trim() !== "" ? input.email.slice(0, BOT_CHECK_LIMITS.emailChars) : null;

		const presented = hashSecret(input.secret);
		const site: Site | null = await prisma.botCheckSite.findUnique({
			where: { secretHash: presented },
			select: { id: true, databaseConfigId: true, publicKey: true, secretHash: true, hostnames: true, mode: true, highVolume: true },
		});
		if (!site || !hashesEqual(site.secretHash, presented)) return await unauthenticated(caller, E.invalidSecret);
		const charged = await chargeSite(site);
		if (!charged.allowed) return limited(charged);
		// SHIELD: the plan's checks a month (SaaS only; soft until its hard ceiling).
		const monthly = await chargeBotCheckVerification(site.databaseConfigId);
		if (!monthly.allowed) return limited(monthly);

		if (input.response === undefined || input.response === null || input.response === "") return refused([E.missingResponse]);
		if (typeof input.response !== "string") return refused([E.invalidResponse]);

		const remoteVisitor = validAddress(input.remoteip) ? visitorHash(site.id, input.remoteip) : null;
		const token = parseToken(input.response);
		if (!token || token.challenge.parameters.algorithm !== BOT_CHECK_ALGORITHM) {
			await recordRefusal(site, [E.invalidResponse], "", remoteVisitor, expectedScope);
			return refused([E.invalidResponse]);
		}

		const checked = await verifySolution({
			challenge: token.challenge as Parameters<typeof verifySolution>[0]["challenge"],
			solution: { ...token.solution, time: 0 } as Parameters<typeof verifySolution>[0]["solution"],
			deriveKey,
			hmacSignatureSecret: challengeKey(site.id),
		});
		if (checked.expired) {
			await recordRefusal(site, [E.duplicate], "", remoteVisitor, expectedScope);
			return refused([E.duplicate]);
		}
		const data = checked.invalidSignature ? null : signedData(token);
		if (!checked.verified || !data || data.sk !== site.publicKey) {
			await recordRefusal(site, [E.invalidResponse], "", remoteVisitor, expectedScope);
			return refused([E.invalidResponse]);
		}

		// From here the token's contents are the server's own.
		const hostname = data.h;
		const challengeTs = new Date(data.ts * 1000).toISOString();
		const visitor = remoteVisitor ?? (data.v || null);
		const scope = data.sc ?? null;
		const scoped = scope ? { scope } : {};
		if (expectedScope !== null && expectedScope !== scope) {
			// A token for another tenant, or one with no tenant, presented as this one's.
			await recordRefusal(site, [E.invalidResponse], hostname, visitor, expectedScope);
			return refused([E.invalidResponse]);
		}
		if (!hostAllowed(hostname, site.hostnames)) {
			await recordRefusal(site, [E.hostname], hostname, visitor, scope);
			return refused([E.hostname], 200, { challenge_ts: challengeTs, hostname, ...scoped });
		}

		const signals = knownSignals(data.s);
		if (remoteVisitor && data.v && remoteVisitor !== data.v) signals.push("address_changed");
		if (token.automation) signals.push("client_automation");
		if (visitor && (await repeatedFailures(site.id, visitor, scope, now))) signals.push("repeated_failures");
		if (validAddress(input.remoteip) && !signals.includes("denied_address") && (await denyListed(site.databaseConfigId, input.remoteip))) signals.push("denied_address");

		let agent = data.a || null;
		let passportId = data.p || null;
		if (!agent && typeof input.agent_passport === "string" && input.agent_passport.trim()) {
			const result = await checkAgent(input.agent_passport.trim(), hostname, site.databaseConfigId);
			if (result.status === "verified") {
				agent = result.name;
				passportId = result.passportId;
			} else signals.push(result.status === "invalid" ? "invalid_passport" : "agent_not_allowed");
		}

		const verdict = decideVerdict({ agent: !!agent, signals, signedIn: data.u, widget: token.widget });
		const blocked = verdict === "likely_bot" && site.mode === "enforce";
		const codes = blocked ? [E.bot] : [];
		try {
			await prisma.botCheckEvent.create({
				data: {
					siteId: site.id,
					databaseConfigId: site.databaseConfigId,
					tokenHash: sha256Hex(token.challenge.signature),
					passportId,
					success: !blocked,
					verdict,
					errorCodes: codes,
					signals,
					hostname,
					agent,
					visitorHash: visitor,
					scope,
				},
			});
		} catch (err) {
			if (!isUniqueViolation(err)) throw err;
			await recordRefusal(site, [E.duplicate], hostname, visitor, scope);
			return refused([E.duplicate], 200, { challenge_ts: challengeTs, hostname, ...scoped });
		}
		const reputation = email === null ? null : await emailReputation(email);
		const emailed = reputation
			? {
				email: {
					domain: reputation.domain,
					invalid: reputation.invalid,
					disposable: reputation.disposable,
					no_mx: reputation.noMx,
					free_provider: reputation.freeProvider,
					dns_unavailable: reputation.dnsUnavailable,
				},
			}
			: {};
		return { status: 200, body: { success: !blocked, "error-codes": codes, challenge_ts: challengeTs, hostname, verdict, agent, ...scoped, ...emailed } };
	} catch (err) {
		consoleLog(`Bot check verification failed: ${err instanceof Error ? err.name : "error"}`);
		return refused([E.internal], 500);
	}
}
