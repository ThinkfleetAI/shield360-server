import { parseOsvVuln } from "@/lib/security/code/osv";
import { normalisePackage } from "@/lib/security/rasp/advisories";
import { fromOsvEcosystem } from "@/lib/security/os-packages/ecosystems";
import type { RaspEcosystem } from "@/lib/security/rasp/types";
import type { ImportedAdvisory } from "./imported";
import type { OsvEvent, OsvRange } from "./versions";
// SHIELD: CVE function guards — the functions OSV names.
import { osvAffectedFunctions } from "./guards";

// SHIELD: virtual patching — one OSV.dev record as Known CVEs advisories,
// one per affected package in an ecosystem the SDKs report. Severity, CVSS,
// summary and aliases are read the way code security reads them
// (code/osv.ts parseOsvVuln); the ranges are kept as OSV gives them
// (SEMVER and ECOSYSTEM; GIT ranges name commits, which no SDK reports).
// Every string is clipped and checked: the record is untrusted input.

/** OSV's ecosystem names, as the SDKs name them. */
export const OSV_TO_RASP: Record<string, RaspEcosystem> = {
	npm: "npm",
	PyPI: "pypi",
	Go: "go",
	Maven: "maven",
	NuGet: "nuget",
	Packagist: "packagist",
	"crates.io": "cargo",
};

const MAX_AFFECTED = 200;
const MAX_RANGES = 20;
const MAX_EVENTS = 50;
const MAX_VERSIONS = 500;
const MAX_REFERENCES = 20;

const CONTROL = /[\u0000-\u001f\u007f]/g;
const clip = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(CONTROL, " ").trim().slice(0, max) : "");
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_~:-]{0,99}$/;
const NAME = /^[A-Za-z0-9@_][A-Za-z0-9@/._+~:-]{0,213}$/;

function events(raw: unknown): OsvEvent[] {
	const out: OsvEvent[] = [];
	for (const e of Array.isArray(raw) ? raw.slice(0, MAX_EVENTS) : []) {
		if (!e || typeof e !== "object") continue;
		const r = e as Record<string, unknown>;
		for (const kind of ["introduced", "fixed", "last_affected", "limit"] as const) {
			const v = clip(r[kind], 100);
			if (v && (VERSION.test(v) || (kind === "introduced" && v === "0"))) {
				out.push({ [kind]: v });
				break;
			}
		}
	}
	return out;
}

function ranges(raw: unknown): OsvRange[] {
	const out: OsvRange[] = [];
	for (const r of Array.isArray(raw) ? raw.slice(0, MAX_RANGES) : []) {
		const type = (r as { type?: unknown })?.type;
		if (type !== "SEMVER" && type !== "ECOSYSTEM") continue;
		const ev = events((r as { events?: unknown }).events);
		if (ev.some((e) => e.introduced !== undefined)) out.push({ type, events: ev });
	}
	return out;
}

function references(raw: unknown): string[] {
	const out = new Set<string>();
	for (const r of Array.isArray(raw) ? raw : []) {
		const url = clip((r as { url?: unknown })?.url, 500);
		if (/^https?:\/\/[^\s"'<>]+$/.test(url)) out.add(url);
		if (out.size >= MAX_REFERENCES) break;
	}
	return Array.from(out);
}

export type NormalizedRecord = { id: string; modified: Date; withdrawn: boolean; advisories: ImportedAdvisory[] };

/** The Known CVEs advisories in one OSV record; null when it is not an OSV record. */
export function normalizeOsvRecord(raw: unknown): NormalizedRecord | null {
	const parsed = parseOsvVuln(raw);
	if (!parsed) return null;
	const record = raw as { affected?: unknown; references?: unknown };
	const refs = references(record.references);
	const severity = parsed.severity === "UNKNOWN" ? "unknown" : parsed.severity.toLowerCase();
	const byPackage = new Map<string, ImportedAdvisory>();
	for (const a of Array.isArray(record.affected) ? record.affected.slice(0, MAX_AFFECTED) : []) {
		const pkg = (a as { package?: { ecosystem?: unknown; name?: unknown } })?.package;
		const osvEcosystem = clip(pkg?.ecosystem, 60);
		// SHIELD: OS package inventory — an OS ecosystem keeps its release ("Debian:12" → "debian:12").
		const ecosystem = (OSV_TO_RASP[osvEcosystem.split(":")[0]] ?? fromOsvEcosystem(osvEcosystem) ?? undefined) as ImportedAdvisory["ecosystem"] | undefined;
		const rawName = clip(pkg?.name, 214);
		if (!ecosystem || !NAME.test(rawName)) continue;
		const name = normalisePackage(ecosystem, rawName);
		const rs = ranges((a as { ranges?: unknown }).ranges);
		const versions = (Array.isArray((a as { versions?: unknown }).versions) ? ((a as { versions: unknown[] }).versions as unknown[]) : [])
			.map((v) => clip(v, 100))
			.filter((v) => VERSION.test(v))
			.slice(0, MAX_VERSIONS);
		if (!rs.length && !versions.length) continue;
		const key = `${ecosystem}\u0000${name}`;
		const existing = byPackage.get(key);
		const functions = osvAffectedFunctions(a, ecosystem, name);
		if (existing) {
			if (functions.length) existing.functions = [...(existing.functions ?? []), ...functions].slice(0, 20);
			// The same package listed twice in one record (two range sets): one row with both.
			existing.ranges = [...existing.ranges, ...rs].slice(0, MAX_RANGES);
			existing.versions = Array.from(new Set([...existing.versions, ...versions])).slice(0, MAX_VERSIONS);
			existing.fixed = Array.from(new Set([...existing.fixed, ...rs.flatMap((r) => r.events.map((e) => e.fixed).filter((f): f is string => !!f))])).slice(0, 20);
			continue;
		}
		byPackage.set(key, {
			id: parsed.id,
			aliases: parsed.aliases,
			ecosystem,
			package: name,
			ranges: rs,
			versions,
			fixed: Array.from(new Set(rs.flatMap((r) => r.events.map((e) => e.fixed).filter((f): f is string => !!f)))).slice(0, 20),
			severity,
			cvss: parsed.cvss,
			summary: parsed.summary,
			references: refs,
			source: parsed.source,
			// SHIELD: generic protection — CWE ids map the advisory to an attack class (generic.ts).
			cwe: parsed.cwe,
			...(functions.length ? { functions } : {}),
			modified: parsed.modified.toISOString(),
		});
	}
	return { id: parsed.id, modified: parsed.modified, withdrawn: !!parsed.withdrawn, advisories: Array.from(byPackage.values()) };
}
