import prisma from "@/lib/prisma";
import { sha256 } from "@/lib/platform/change-control/hash";
import { definitionOf, storedFields } from "./parse";
import type { FlagDefinition, Segment } from "./engine";
import { liveSegments } from "./segments";
import { FLAG_LIMITS } from "./types";

// SHIELD: feature flags — what an SDK fetches: the environment's live flags
// (archived ones left out) as the engine reads them, and a version the SDK
// sends back as If-None-Match so an unchanged environment answers 304.
//
// Only what evaluation needs leaves: no names, descriptions, ids or authors.
// A stored flag that no longer validates is left out, so an SDK serves the
// caller's default for it rather than guessing.

/** SHIELD: segments ride along, for the rules that name them (in_segment / not_in_segment). */
export type RulesFeed = { version: string; flags: FlagDefinition[]; segments: Segment[] };

export async function rulesFeed(databaseConfigId: string): Promise<{ feed: RulesFeed; etag: string }> {
	const rows = await prisma.featureFlag.findMany({
		where: { databaseConfigId, archived: false },
		orderBy: { key: "asc" },
		take: FLAG_LIMITS.flagsPerEnvironment,
	});
	const flags: FlagDefinition[] = [];
	for (const row of rows) {
		const fields = storedFields(row);
		if (fields) flags.push(definitionOf(fields, row.salt, row.version));
	}
	const segments = await liveSegments(databaseConfigId);
	const version = sha256(JSON.stringify({ flags, segments })).slice(0, 32);
	return { feed: { version, flags, segments }, etag: `"${version}"` };
}

/** Whether an If-None-Match header names this ETag (or is `*`). */
export function etagMatches(header: string | null | undefined, etag: string): boolean {
	if (!header) return false;
	return header
		.split(",")
		.map((part) => part.trim().replace(/^W\//, ""))
		.some((tag) => tag === etag || tag === "*");
}
