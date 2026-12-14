import { createChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import prisma from "@/lib/prisma";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { countChallenge } from "./challenge-counts";
import { hostAllowed, normaliseHost, requestHost } from "./hostnames";
import { challengeKey, isPublicKey, visitorHash } from "./keys";
import { PASSPORT_HEADER, automationUserAgent, checkAgent, denyListed, hasSession } from "./signals";
import { BOT_CHECK_LIMITS, isScope, type BotCheckSignal } from "./types";

// SHIELD: Shield360 Bot Check — issuing a challenge. Everything the verifier
// needs later goes in the challenge's signed data, so a pod that never saw the
// challenge can check the token, and nothing has to be stored until a token is
// spent. The signature covers the site key, the host, the signals and the
// expiry; a client can read them but change none of them.
//
// What the host check is worth:
//
//   A browser page   The host comes from Origin, which a page cannot change, so
//                    another site's page cannot use this key in its visitors'
//                    browsers.
//   A sandboxed page Origin is "null" and there is usually no Referer, so
//                    nothing can prove where it runs. The widget says what host
//                    it is on; that is a claim, and any page can make it. Sites
//                    must opt in (allowSandboxed); the claim must be on the
//                    list, and the check is marked unproven_host.
//   A script         Sends any Origin it likes, so the allow list never stops a
//                    script doing the work for a listed host. That is what the
//                    work, the rate signals and single use are for.
//
// So the hostname siteverify returns is what the browser reported or the page
// claimed, never proof of where the check ran.
//
// A scope (the widget's data-scope) names one tenant of a platform that serves
// many from one site key. It goes in the signed data, so a token issued for one
// tenant cannot be presented as another's, and the rate signals count per
// (site, scope): visitors behind one office address are not pooled across every
// tenant. Without a scope a challenge is exactly what it always was. A scope is
// the page's own claim, like a sandboxed page's host: it separates tenants'
// counts and logs, and proves nothing about who asked.

export const BOT_CHECK_ALGORITHM = "PBKDF2/SHA-256";

/** What the challenge's signed data carries. Short names: it travels in every form post. */
export type ChallengeData = {
	/** The site's public key. */
	sk: string;
	/** The host the challenge was issued for. */
	h: string;
	/** Issued, in seconds. */
	ts: number;
	/** Comma-separated signal codes. */
	s: string;
	/** Hash of the visitor's address, when one could be believed. */
	v: string;
	/** A verified agent's name and passport id. */
	a: string;
	p: string;
	/** A Shield360 session came with the request. */
	u: boolean;
	/** The tenant scope the page gave; absent when it gave none. */
	sc?: string;
};

export type ChallengeAnswer = { status: number; body: unknown; retryAfter?: number };

/** The rounds per attempt: the default, or an operator's choice for slow fleets. */
export function powCost(env: Record<string, string | undefined> = process.env): number {
	const configured = Number(env.SHIELD360_BOT_CHECK_POW_COST);
	return Number.isInteger(configured) && configured >= 1 && configured <= 1_000_000 ? configured : BOT_CHECK_LIMITS.defaultCost;
}

const retryAfter = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

export async function issueChallenge(request: Request, now = new Date()): Promise<ChallengeAnswer> {
	const params = new URL(request.url).searchParams;
	const sitekey = params.get("sitekey");
	if (!isPublicKey(sitekey)) return { status: 400, body: { error: "invalid-sitekey" } };
	const rawScope = params.get("scope");
	if (rawScope && !isScope(rawScope)) return { status: 400, body: { error: "invalid-scope" } };
	const scope = rawScope || null;

	const address = clientAddress(request.headers);
	const limit = await getLimiter().consume(`bot-check:challenge:${address ?? "shared"}`, address ? BOT_CHECK_LIMITS.addressPerMinute : BOT_CHECK_LIMITS.sharedPerMinute, 60_000);
	if (!limit.allowed) return { status: 429, body: { error: "rate-limited" }, retryAfter: retryAfter(limit.resetMs) };

	const site = await prisma.botCheckSite.findUnique({ where: { publicKey: sitekey }, select: { id: true, databaseConfigId: true, hostnames: true, allowSandboxed: true } });
	if (!site) return { status: 404, body: { error: "unknown-sitekey" } };
	const proven = requestHost(request.headers);
	const host = proven ?? (site.allowSandboxed ? normaliseHost(params.get("hostname")) : null);
	if (!host || !hostAllowed(host, site.hostnames)) return { status: 403, body: { error: "hostname-not-allowed" } };

	const signals: BotCheckSignal[] = proven ? [] : ["unproven_host"];
	const passport = request.headers.get(PASSPORT_HEADER)?.trim();
	let agentName = "";
	let passportId = "";
	if (passport) {
		// A store fault is not a forged passport: the visitor is simply not proven, and siteverify can still ask.
		try {
			const agent = await checkAgent(passport, host, site.databaseConfigId);
			if (agent.status === "verified") {
				agentName = agent.name;
				passportId = agent.passportId;
			} else signals.push(agent.status === "invalid" ? "invalid_passport" : "agent_not_allowed");
		} catch (err) {
			consoleLog(`Bot check passport check failed: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	if (automationUserAgent(request.headers.get("user-agent"))) signals.push("automation_user_agent");
	let visitor = "";
	if (address) {
		visitor = visitorHash(site.id, address);
		const counter = scope ? `bot-check:site:${site.id}:scope:${scope}:${visitor}` : `bot-check:site:${site.id}:${visitor}`;
		const perSite = await getLimiter().consume(counter, BOT_CHECK_LIMITS.sitePerMinute, 60_000);
		if (!perSite.allowed) signals.push("high_rate");
		if (await denyListed(site.databaseConfigId, address).catch(() => false)) signals.push("denied_address");
	}

	const data: ChallengeData = {
		sk: sitekey,
		h: host,
		ts: Math.floor(now.getTime() / 1000),
		s: signals.join(","),
		v: visitor,
		a: agentName,
		p: passportId,
		u: await hasSession(request),
		...(scope ? { sc: scope } : {}),
	};
	const challenge = await createChallenge({
		algorithm: BOT_CHECK_ALGORITHM,
		cost: powCost(),
		keyPrefix: BOT_CHECK_LIMITS.keyPrefix,
		expiresAt: new Date(now.getTime() + BOT_CHECK_LIMITS.challengeSeconds * 1000),
		data,
		deriveKey,
		hmacSignatureSecret: challengeKey(site.id),
	});
	// SHIELD: counted for the completion rate; batched, never awaited.
	countChallenge(site, now);
	return { status: 200, body: challenge };
}
