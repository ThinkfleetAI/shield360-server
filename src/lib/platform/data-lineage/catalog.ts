import prisma from "@/lib/prisma";
import type { Window } from "@/lib/platform/collector/queries";
import { channelDefault, sensitiveAction } from "@/lib/platform/collector/enforcement-settings";
import { effectiveEnforcementPolicy, organisationIdOfConfig } from "@/lib/platform/collector/enforcement-store";
import { listAuthorizations, listDictionary } from "@/lib/platform/data-gateway/store";
import { buildCatalog, catalogSummary, defaultSensitivity, isSensitivity, type CatalogReport, type ClassificationUpdate, type StoredClassification } from "./catalog-model";
import { summarise } from "./derive";
import { readLineageFlows } from "./sources";
import { isGuardKind, type LineageOrigin } from "./types";

// SHIELD: data classification catalog — read and written for one
// organisation; the handling, dictionary coverage and lineage shown beside
// each entry are the caller's current environment's. The organisation comes
// from the environment the caller resolved to, never from a body.

export async function readStoredClassifications(organisationId: string | null): Promise<StoredClassification[]> {
	if (!organisationId) return [];
	return prisma.dataClassification.findMany({
		where: { organisationId },
		select: { key: true, owner: true, sensitivity: true, description: true, updatedAt: true },
		orderBy: { key: "asc" },
	});
}

export async function readCatalog(tenantId: string, window: Window, canManage: boolean): Promise<CatalogReport & { unavailable: LineageOrigin[] }> {
	const organisationId = await organisationIdOfConfig(tenantId);
	const [stored, policy, dictionary, authorizations, lineage] = await Promise.all([
		readStoredClassifications(organisationId),
		effectiveEnforcementPolicy(tenantId),
		listDictionary(tenantId),
		listAuthorizations(tenantId),
		readLineageFlows(tenantId, window, { origins: ["data_gateway", "mcp_gateway", "guard"] }),
	]);
	const entries = buildCatalog({
		stored,
		handlingOf: (channel, kind) => (isGuardKind(kind) ? sensitiveAction(policy.settings, channel, kind) : channelDefault(policy.settings, channel)),
		dictionary,
		authorizations,
		flows: lineage.flows,
	});
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		entries,
		summary: catalogSummary(entries),
		canManage,
		unavailable: lineage.unavailable,
	};
}

/** Creates or updates one entry; returns the names of the fields that changed. */
export async function saveClassification(organisationId: string, userId: string | null, update: ClassificationUpdate): Promise<{ changed: string[] }> {
	const before = await prisma.dataClassification.findUnique({ where: { organisationId_key: { organisationId, key: update.key } } });
	const next = {
		owner: update.owner ?? before?.owner ?? "",
		sensitivity: update.sensitivity === undefined ? (before?.sensitivity ?? null) : update.sensitivity,
		description: update.description ?? before?.description ?? "",
	};
	const changed = (["owner", "sensitivity", "description"] as const).filter((f) => next[f] !== (before ? before[f] : f === "sensitivity" ? null : ""));
	if (!changed.length) return { changed };
	await prisma.dataClassification.upsert({
		where: { organisationId_key: { organisationId, key: update.key } },
		create: { organisationId, key: update.key, ...next, updatedByUserId: userId },
		update: { ...next, updatedByUserId: userId },
	});
	return { changed };
}

/**
 * Evidence for controls and the evidence package: what the period's lineage
 * covered, by classification, and which classifications seen have no owner.
 * Counts and classification keys only — no node names. A classification more
 * sensitive than internal that was seen with no owner is "unowned". Traces are left out:
 * spans carry no classification, and reading a period of them is the
 * costliest read lineage makes.
 */
export async function lineageEvidence(tenantId: string, window: Window) {
	const organisationId = await organisationIdOfConfig(tenantId);
	const [stored, lineage] = await Promise.all([
		readStoredClassifications(organisationId),
		readLineageFlows(tenantId, window, { origins: ["data_gateway", "mcp_gateway", "guard"] }),
	]);
	if (lineage.unavailable.length === 3) throw new Error("No lineage origin could be read.");
	const byKey = new Map(stored.map((s) => [s.key, s]));
	const summary = summarise(lineage.flows);
	const classifications = summary.byClassification.map((c) => {
		const s = byKey.get(c.key);
		const sensitivity = isSensitivity(s?.sensitivity) ? s!.sensitivity : defaultSensitivity(c.key);
		return { ...c, sensitivity, owned: !!s?.owner.trim() };
	});
	return {
		flows: summary.flows,
		events: summary.events,
		sources: summary.sources,
		consumers: summary.consumers,
		destinations: summary.destinations,
		sensitiveFlows: summary.sensitiveFlows,
		outcomes: summary.outcomes,
		byOrigin: summary.byOrigin,
		classifications,
		// Public and internal data need no named owner; anything more sensitive does.
		unowned: classifications.filter((c) => !c.owned && (c.sensitivity === "confidential" || c.sensitivity === "restricted")).map((c) => c.key),
		unavailable: lineage.unavailable,
	};
}

export type LineageEvidence = Awaited<ReturnType<typeof lineageEvidence>>;
