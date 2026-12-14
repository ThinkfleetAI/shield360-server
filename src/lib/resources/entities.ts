// SHIELD: resource merging — the Infrastructure list shows each machine once.
// Pure and client-safe.
//
// The list reads hosts by name (host.name, else k8s.node.name, else the SDKs'
// point-level host.name). One machine can report under two names, for
// example a collector whose resourcedetection reads the DNS name
// (web-01.corp.example.com) beside another that reads the OS name (web-01),
// both with the same host.id. The identity read (buildHostIdentityQuery)
// gives each name's identifiers; rows whose names are one resource are
// shown as one row under the freshest name, with the others as aliases.
// A name that two different resources report (two machines called web-01 in
// different clouds) is never merged and is flagged instead.

import type { InfraEntity } from "@/lib/infrastructure/shared";
import { HOST_IDENTITY_KEYS } from "@/lib/resources/sql";
import { groupResources, sourcesOf, type Fragment } from "@/lib/resources/identity";

type Row = Record<string, unknown>;

/** The resources each host name belongs to, from identity rows. */
export function hostResourcesByName(rows: readonly Row[]): Map<string, { id: string; sources: Fragment["sources"] }[]> {
	const entities: string[] = [];
	const fragments: Fragment[] = [];
	for (const row of rows) {
		const entity = typeof row.entity === "string" ? row.entity : "";
		if (!entity) continue;
		const attrs: Record<string, string> = {};
		for (const key of HOST_IDENTITY_KEYS) if (typeof row[key] === "string" && row[key] !== "") attrs[key] = row[key] as string;
		// The list's own name is the one the fragment goes by.
		attrs["host.name"] = attrs["host.name"] || entity;
		const scopes = Array.isArray(row.scopes) ? (row.scopes as unknown[]).map(String) : [];
		entities.push(entity);
		fragments.push({ attrs, sources: sourcesOf(attrs, scopes), lastSeen: typeof row.lastSeen === "string" ? row.lastSeen : null });
	}
	const out = new Map<string, { id: string; sources: Fragment["sources"] }[]>();
	for (const { resource, members } of groupResources("host", fragments)) {
		for (const name of Array.from(new Set(members.map((i) => entities[i])))) {
			const list = out.get(name) || [];
			list.push({ id: resource.id, sources: resource.sources });
			out.set(name, list);
		}
	}
	return out;
}

const METRIC_KEYS = ["cpu", "memory", "disk", "memoryBytes", "eventLoopSeconds", "receiveBps", "transmitBps"] as const;

/**
 * The list's rows with each resource once: rows whose names are the same
 * resource merge into the freshest one (its readings first, the others' to
 * fill gaps), the other names kept as `aliases`. Order is kept.
 */
export function mergeEntityRows(rows: readonly InfraEntity[], byName: Map<string, { id: string; sources: Fragment["sources"] }[]>): InfraEntity[] {
	const groups = new Map<string, InfraEntity[]>();
	const order: string[] = [];
	const meta = new Map<string, { sources: Fragment["sources"]; shared: boolean }>();
	for (const row of rows) {
		const resources = byName.get(row.name) || [];
		const shared = resources.length > 1;
		const key = resources.length === 1 ? resources[0].id : `name:${row.name}`;
		if (!groups.has(key)) {
			groups.set(key, []);
			order.push(key);
		}
		groups.get(key)!.push(row);
		const sources = Array.from(new Set(resources.flatMap((r) => r.sources)));
		meta.set(key, { sources, shared });
	}
	return order.map((key) => {
		const list = groups.get(key)!;
		const sorted = [...list].sort((x, y) => (y.lastSeen || "").localeCompare(x.lastSeen || "") || x.name.localeCompare(y.name));
		const merged: InfraEntity = { ...sorted[0], services: Array.from(new Set(sorted.flatMap((e) => e.services))).slice(0, 5) };
		for (const other of sorted.slice(1)) {
			for (const k of METRIC_KEYS) if ((merged[k] === undefined || merged[k] === null) && typeof other[k] === "number") merged[k] = other[k];
		}
		const m = meta.get(key)!;
		if (sorted.length > 1) merged.aliases = sorted.slice(1).map((e) => e.name).sort();
		if (m.sources.length) merged.sources = m.sources;
		if (m.shared) merged.sharedName = true;
		return merged;
	});
}
