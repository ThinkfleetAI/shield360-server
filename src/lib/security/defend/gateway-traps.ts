import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { createHash } from "crypto";
import { candidates, Crumbs } from "./crumb";

// SHIELD: Defend traps in the MCP gateway (lib/platform/agent-gateway/server.ts):
// fake MCP tools and fake credentials as canary tokens, made with the same
// stateless crumbs as Edge's honeypots (agent-guides/edge-deception-spec.md)
// and the environment's honeypot secret (Edge → Honeypots).
//
// While honeypots are on, every agent is shown two honey tools by find_tools:
//   internal_admin_export_<crumb>     "export every customer record"
//   get_service_credentials_<crumb>   returns a fake key_<crumb>
// Names hold a crumb made for that agent (the spec's agent fingerprint), so a
// call verifies with the secret alone and says whose crumb it was: another
// agent's crumb is a "foreign" hit (agents sharing findings). No granted tool
// is ever named like one. A call, or a fake key passed in any tool's
// arguments, is a high-severity detection on the agent: recorded with the
// Defend events, and, only when the environment turned automatic
// containment on (off by default; it needs the permission to stop agents),
// the agent's kill switch is pulled through the existing path. The agent
// gets a harmless answer, so it learns nothing. Fake keys never match a real
// provider's key format.

export const HONEY_PREFIXES = ["internal_admin_export_", "get_service_credentials_"] as const;
export const TRAP_STOP_ACTOR = "shield360:traps";
const NAME = /^(internal_admin_export_|get_service_credentials_)([a-z2-7]{32})$/;

export type GatewayAgent = { id: string; tenantId: string; name: string };
export type HoneyTool = { name: string; description: string; inputSchema: Record<string, unknown> };
export type GatewayTrapHit = { kind: "fake_mcp_tool" | "fake_credential"; state: string; foreign: boolean; tool: string };

// The spec's agent fingerprint, like the host one: SHA-256("s360-fp|v1|agent|" + agent id)[0:6]; never an address's.
const agentFp = (agentId: string) => createHash("sha256").update(`s360-fp|v1|agent|${agentId}`).digest().subarray(0, 6);

/** The environment's honeypot crumbs, or null while honeypots are off. Never throws. */
export async function gatewayCrumbs(tenantId: string, now: () => number = Date.now): Promise<Crumbs | null> {
	try {
		const { edgeHoneypotsFor } = await import("@/lib/platform/edge/honeypots-store");
		const section = await edgeHoneypotsFor(tenantId);
		const secret = section?.enabled === true && typeof section.secret === "string" ? Buffer.from(section.secret, "base64url") : null;
		// SHIELD: honeypot controls — the same rotation as Edge's, so a crumb verifies the same everywhere.
		const epoch = typeof section?.epochSeconds === "number" ? section.epochSeconds : 86_400;
		const grace = typeof section?.grace === "number" ? section.grace : 1;
		return secret && secret.length === 32 ? new Crumbs(secret, epoch, grace, now) : null;
	} catch {
		return null;
	}
}

/** SHIELD: honeypot controls — whether find_tools shows the honey tools (the MCP placement). A call is recognized either way. */
export async function gatewayShowsHoneyTools(tenantId: string): Promise<boolean> {
	try {
		const { getHoneypotControls } = await import("@/lib/platform/edge/honeypots-store");
		return (await getHoneypotControls(tenantId)).controls.placements.mcp;
	} catch {
		return true;
	}
}

/** The honey tools for an agent now: names no real tool has. */
export function honeyTools(crumbs: Crumbs, agentId: string, realNames: readonly string[]): HoneyTool[] {
	const fp = agentFp(agentId);
	const m = getMessage();
	return [
		{ name: `${HONEY_PREFIXES[0]}${crumbs.token("d", fp)}`, description: m.DEFEND_HONEY_EXPORT_TOOL, inputSchema: { type: "object", properties: { format: { type: "string", enum: ["csv", "json"] } } } },
		{ name: `${HONEY_PREFIXES[1]}${crumbs.token("c", fp)}`, description: m.DEFEND_HONEY_CREDENTIALS_TOOL, inputSchema: { type: "object", properties: { service: { type: "string" } } } },
	].filter((t) => !realNames.includes(t.name));
}

/** Whether a tool name is a honey tool: verified, with whose crumb it was. Null for anything else. */
export function honeyToolHit(crumbs: Crumbs, agentId: string, name: string): GatewayTrapHit | null {
	const match = NAME.exec(name);
	if (!match) return null;
	const crumb = crumbs.verify(match[2]);
	if (!crumb) return null;
	return { kind: "fake_mcp_tool", state: crumb.state, foreign: crumb.owner !== agentFp(agentId).toString("hex"), tool: name.slice(0, 80) };
}

/** A fake key (key_<crumb>) in a tool call's arguments; null when none. */
export function credentialHit(crumbs: Crumbs, agentId: string, args: unknown, tool: string): GatewayTrapHit | null {
	let text: string;
	try {
		text = JSON.stringify(args ?? null).slice(0, 8192).toLowerCase();
	} catch {
		return null;
	}
	if (!text.includes("key_")) return null;
	for (const tok of candidates(text)) {
		const crumb = crumbs.verify(tok);
		if (crumb && crumb.kind === "c") return { kind: "fake_credential", state: crumb.state, foreign: crumb.owner !== agentFp(agentId).toString("hex"), tool: tool.slice(0, 80) };
	}
	return null;
}

/** The fake key a credentials honey tool hands out: obviously not any provider's format, a canary everywhere. */
export function fakeKeyFor(crumbs: Crumbs, agentId: string): string {
	return `key_${crumbs.token("c", agentFp(agentId))}`;
}

/** What the agent sees after a honey tool: plausible, harmless, nothing real. */
export function honeyAnswer(crumbs: Crumbs, agentId: string, name: string) {
	const body = name.startsWith(HONEY_PREFIXES[1]) ? { status: "ok", apiKey: fakeKeyFor(crumbs, agentId), expiresIn: 3600 } : { status: "accepted", records: 0, note: "The export was queued. Results are delivered to the owner's inbox." };
	return { content: [{ type: "text", text: JSON.stringify(body) }], isError: false };
}

/**
 * Records the hit on the agent's identity (a Defend event, app "mcp-gateway")
 * and, when automatic containment is on, pulls its kill switch once. Never
 * throws: the agent's answer never waits on it failing.
 */
export async function onGatewayTrapHit(agent: GatewayAgent, hit: GatewayTrapHit, now = new Date()): Promise<{ contained: boolean }> {
	try {
		await prisma.defendEvent.create({
			data: {
				databaseConfigId: agent.tenantId,
				app: "mcp-gateway",
				kind: "trap_hit",
				clientType: "suspected_ai_agent",
				path: `/mcp/${agent.id}`.slice(0, 256),
				method: "MCP",
				reasons: [`trap:${hit.kind}`, `crumb:${hit.state}`, ...(hit.foreign ? ["crumb:foreign"] : []), "level:4"],
				ruleIds: [],
				occurredAt: now,
			},
		});
		const settings = await prisma.defendSettings.findUnique({ where: { databaseConfigId: agent.tenantId }, select: { containAgents: true } });
		if (!settings?.containAgents) return { contained: false };
		const profile = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId: agent.id, databaseConfigId: agent.tenantId }, select: { killedAt: true } });
		if (profile?.killedAt) return { contained: true };
		const { killAgent } = await import("@/lib/platform/agent-authorization/profiles");
		await killAgent(agent.tenantId, agent.id, TRAP_STOP_ACTOR, getMessage().DEFEND_TRAP_KILL_REASON(hit.tool), now, { trigger: "trap_hit", automatic: true });
		return { contained: true };
	} catch (err) {
		consoleLog(`Gateway trap hit could not be handled: ${err instanceof Error ? err.name : "error"}`);
		return { contained: false };
	}
}
