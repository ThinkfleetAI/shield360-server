import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import { PASSPORT_HEADER, PASSPORT_TYPE, type PassportClaims } from "@/lib/platform/agent-authorization/passports/claims";
import { verifyPassportOnline } from "@/lib/platform/agent-authorization/passports/verify";
import { parseJws } from "@/lib/platform/agent-authorization/signing";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { getInboundPolicy } from "@/lib/platform/inbound-agents/policy";
import { ASSURANCE_LEVELS } from "@/lib/platform/inbound-agents/types";
import { parseCidr } from "@/lib/security/rasp/rule-expr";
import { BOT_CHECK_BOT_SIGNALS, BOT_CHECK_LIMITS, type BotCheckSignal, type BotCheckVerdict } from "./types";

// SHIELD: Shield360 Bot Check — what a verdict is made of.
//
// verified_agent  a passport the issuer stands behind, which the environment's
//                 inbound policy accepts. The strongest statement there is.
// likely_bot      a server-side signal, or the widget's own report of
//                 automation. The widget's report is advisory: a client can
//                 lie, but only to its own advantage by staying quiet, and a
//                 quiet client still meets every server-side signal.
// signed_in       a Shield360 session cookie reached the challenge. Only a page
//                 on this deployment's own site can carry one; the verdict says
//                 a session exists and never who it is.
// human           the widget ran and solved the work and nothing counts against it.
// unknown         the work was done, without the widget.
//
// A verdict never names a person. An anonymous visitor stays anonymous.

export { PASSPORT_HEADER };

const AUTOMATION_USER_AGENT =
	/\b(?:curl|wget|httpie|python-requests|python-urllib|aiohttp|httpx|go-http-client|java\/|okhttp|libwww-perl|scrapy|node-fetch|axios|undici|headlesschrome|phantomjs|puppeteer|playwright|selenium)\b/i;

/** A missing User-Agent, or one naming an HTTP library or a headless browser. Trivial to change, so one signal among several. */
export function automationUserAgent(value: string | null): boolean {
	return !value || AUTOMATION_USER_AGENT.test(value);
}

/** Whether an address is inside any entry of a list of addresses and CIDR ranges. */
export function addressListed(address: string, list: readonly string[]): boolean {
	const ip = parseCidr(address);
	if (!ip) return false;
	return list.some((entry) => {
		const net = parseCidr(entry);
		if (!net) return false;
		let bits = net.prefix;
		for (let k = 0; k < 16 && bits > 0; k++, bits -= 8) {
			const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
			if ((ip.bytes[k] & mask) !== (net.bytes[k] & mask)) return false;
		}
		return true;
	});
}

/** On the environment's own deny list, the one the Edge firewall and "Block this IP" keep. */
export async function denyListed(databaseConfigId: string, address: string): Promise<boolean> {
	const row = await prisma.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } });
	return !!row && addressListed(address, readStoredEdgeWaf(row.waf).access.deny);
}

export type AgentCheck = { status: "verified"; name: string; passportId: string } | { status: "invalid" } | { status: "not_allowed" };

/** The agent a passport proves, by the issuer's own online check and the environment's inbound policy. */
export async function checkAgent(passport: string, hostname: string, databaseConfigId: string): Promise<AgentCheck> {
	const verdict = await verifyPassportOnline(passport, hostname);
	if (!verdict.valid) return { status: "invalid" };
	const parsed = parseJws<PassportClaims>(passport, PASSPORT_TYPE);
	if (!parsed.ok) return { status: "invalid" };
	const claims = parsed.jws.claims;
	const { policy } = await getInboundPolicy(databaseConfigId);
	if (policy.operators.length) {
		const domain = claims.operator.domain?.toLowerCase();
		if (!policy.operators.includes(claims.operator.id) && !(domain && policy.operators.includes(domain))) return { status: "not_allowed" };
	}
	if (policy.minAssurance !== "none") {
		const held = verdict.assurance ? ASSURANCE_LEVELS.indexOf(verdict.assurance) : -1;
		if (held < ASSURANCE_LEVELS.indexOf(policy.minAssurance)) return { status: "not_allowed" };
	}
	return { status: "verified", name: claims.agent.name.slice(0, BOT_CHECK_LIMITS.agentName), passportId: claims.jti };
}

/** Whether a live Shield360 session came with the request. Any doubt is no. */
export async function hasSession(request: Request): Promise<boolean> {
	if (!request.headers.get("cookie")) return false;
	try {
		const token = await getToken({ req: request as unknown as NextRequest });
		return !!(token?.id || token?.sub);
	} catch {
		return false;
	}
}

export function decideVerdict(input: { agent: boolean; signals: readonly BotCheckSignal[]; signedIn: boolean; widget: boolean }): BotCheckVerdict {
	if (input.agent) return "verified_agent";
	if (input.signals.some((signal) => (BOT_CHECK_BOT_SIGNALS as readonly string[]).includes(signal))) return "likely_bot";
	if (input.signedIn) return "signed_in";
	return input.widget ? "human" : "unknown";
}
