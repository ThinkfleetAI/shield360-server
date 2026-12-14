import prisma from "@/lib/prisma";
import { assetDisplayName } from "./display";
import { describeKey } from "./keys";

// SHIELD: names for inventory keys a screen shows (a risk's linked assets),
// without assembling the whole inventory. A tool, model or vendor key names
// itself; an agent and an MCP server are named from the gateway; an
// application sending traces from the impact assessments that name it. A key
// nothing names comes back without a name, and the screen shows its type.

const MAX_KEYS = 500;

/** Display names by key, for the keys given, in one database config. Never throws. */
export async function assetNames(databaseConfigId: string, keys: string[]): Promise<Record<string, string>> {
	const wanted = Array.from(new Set(keys.filter((k) => typeof k === "string" && k.includes(":")))).slice(0, MAX_KEYS);
	const out: Record<string, string> = {};
	const ids = (prefix: string) => wanted.filter((k) => k.startsWith(`${prefix}:`)).map((k) => k.slice(prefix.length + 1));
	for (const key of wanted) {
		const { type } = describeKey(key);
		if (type === "tool" || type === "model" || type === "vendor") out[key] = assetDisplayName({ key });
	}
	try {
		const [agents, resources, assessed] = await Promise.all([
			ids("gateway").length ? prisma.agentIdentity.findMany({ where: { databaseConfigId, id: { in: ids("gateway") } }, select: { id: true, name: true } }) : [],
			ids("mcp").length ? prisma.toolResource.findMany({ where: { databaseConfigId, id: { in: ids("mcp") } }, select: { id: true, name: true } }) : [],
			ids("otel").length
				? prisma.impactAssessment.findMany({ where: { databaseConfigId, assetKey: { in: wanted.filter((k) => k.startsWith("otel:")) } }, select: { assetKey: true, assetName: true }, orderBy: { version: "desc" } })
				: [],
		]);
		for (const a of agents) out[`gateway:${a.id}`] = a.name;
		for (const r of resources) out[`mcp:${r.id}`] = r.name;
		for (const a of assessed) if (a.assetName && !out[a.assetKey]) out[a.assetKey] = a.assetName;
	} catch {
		// Names are a courtesy: the keys still link to the inventory.
	}
	return out;
}
