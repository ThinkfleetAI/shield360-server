import {
	AI_BUILT_IN_APPS,
	AI_DESKTOP_APPS,
	AI_HOST_PATTERNS,
	AI_PROVIDER_HOSTS,
	AI_WEB_SERVICES,
	normalizeVendor,
	overriddenAppClass,
	type AiDesktopApp,
	type CatalogAdditions,
	type InstalledAppDecision,
} from "@/lib/platform/collector/ai-catalog";
import type { AiEndpoint } from "@/lib/platform/collector/ai-endpoints";
import { devicePolicyVersion } from "@/lib/platform/collector/device-policy";

// SHIELD: the `aiCatalog` block of the device policy — what collectors match
// AI by: provider and AI-product hosts, AI desktop applications, AI websites,
// and the organisation's own cloud AI endpoints. Built from the catalog in
// ai-catalog.ts, this environment's approved additions (the AI analyst's
// classification) and its endpoints (ai-endpoints.ts). Nothing here belongs to
// another environment: both inputs are read by the collector's own database
// config.
//
// The collector merges it into its built-in catalog (cli/internal/collector/
// aicatalog), so a damaged or partial block can only add to what is detected.
// It sends back the version it holds (`?catalog=`), and an unchanged catalog
// is answered with the version alone.
//
// SHIELD: `builtInApps` are applications with AI built in (AI_BUILT_IN_APPS and
// a reviewer's "AI built in" decisions). The collector keeps them apart from
// `apps` — a connection from one is not an AI product's — and recognises them,
// and every app in `apps`, in its installed-software inventory by identifier
// (cli/internal/collector/aisoftware). A reviewer's decision on an installed
// app reaches machines here, by the identifier the collector reported.

export type DeviceAiCatalog = {
	version: string;
	providers: { provider: string; host: string; app: boolean }[];
	apps: { name: string; vendor: string; bundleIds?: string[]; exes?: string[] }[];
	webServices: { name: string; vendor: string; domains: string[]; metered?: boolean }[];
	endpoints: AiEndpoint[];
	/** SHIELD: wildcard hosts (ai-catalog.ts AI_HOST_PATTERNS); older collectors ignore them. */
	hostPatterns: { provider: string; pattern: string; app?: boolean }[];
	/** SHIELD: applications with AI built in. */
	builtInApps: { name: string; vendor: string; bundleIds?: string[]; exes?: string[] }[];
};

export type DeviceAiCatalogAnswer = DeviceAiCatalog | { version: string; unchanged: true };

/** What an environment adds: its approved apps and domains (CatalogOverrides from analyst/classify/overrides.ts). */
export type CatalogInput = {
	apps: Record<string, string>;
	domains: Record<string, { vendor: string }>;
	/** SHIELD: "AI built in" decisions on apps by name, and decisions on installed apps by identifier. */
	builtInApps?: Record<string, string>;
	installed?: Record<string, InstalledAppDecision>;
	/** SHIELD: apps a reviewer said are not AI, by name. */
	notAiApps?: Record<string, true>;
};

// The collector's own limits (aicatalog.Merge); anything past them is dropped there.
const MAX_HOSTS = 500;
const MAX_APPS = 500;
const MAX_SERVICES = 200;

/** The catalog an environment's collectors receive. */
export function buildDeviceAiCatalog(input: { additions: CatalogInput; endpoints: AiEndpoint[] }): DeviceAiCatalog {
	const hosts = new Set<string>();
	const providers: DeviceAiCatalog["providers"] = [];
	for (const entry of AI_PROVIDER_HOSTS) {
		if (hosts.has(entry.host)) continue;
		hosts.add(entry.host);
		providers.push({ provider: entry.provider, host: entry.host, app: entry.app === true });
	}

	// SHIELD: the catalogue's apps, each in the list this environment's
	// reviewers put it in: their decision (by name, then by identifier)
	// overrides the catalogue's class. An app moved to the other list is sent
	// under its identifiers, so the collector reports it by identifier, as it
	// did before the decision; one decided not AI is not sent.
	const apps: DeviceAiCatalog["apps"] = [];
	const builtInApps: DeviceAiCatalog["builtInApps"] = [];
	const placed = new Set<string>();
	const place = (app: AiDesktopApp, own: "ai_tool" | "ai_built_in") => {
		const ids = [...(app.bundleIds ?? []), ...(app.exes ?? [])];
		const decided =
			app.names.map((n) => overriddenAppClass(n, input.additions as CatalogAdditions)).find(Boolean) ??
			ids.map((id) => input.additions.installed?.[id.toLowerCase()]?.class).find(Boolean) ??
			own;
		if (decided === "not_ai") return;
		const list = decided === "ai_tool" ? apps : builtInApps;
		if (decided === own) {
			list.push({
				name: app.names[0],
				vendor: app.vendor,
				...(app.bundleIds?.length ? { bundleIds: [...app.bundleIds] } : {}),
				...(app.exes?.length ? { exes: [...app.exes] } : {}),
			});
			return;
		}
		for (const raw of ids) {
			const id = raw.toLowerCase();
			if (!DEVICE_ID.test(id) || placed.has(id)) continue;
			placed.add(id);
			list.push({ name: id, vendor: app.vendor, ...(id.endsWith(".exe") ? { exes: [id] } : { bundleIds: [id] }) });
		}
	};
	for (const app of AI_DESKTOP_APPS) place(app, "ai_tool");
	for (const app of AI_BUILT_IN_APPS) place(app, "ai_built_in");
	const appNames = new Set(AI_DESKTOP_APPS.flatMap((app) => app.names.map((name) => name.toLowerCase())));
	const builtInCatalogNames = new Set(AI_BUILT_IN_APPS.flatMap((app) => app.names.map((name) => name.toLowerCase())));

	const webServices: DeviceAiCatalog["webServices"] = AI_WEB_SERVICES.map((service) => ({
		name: service.name,
		vendor: service.vendor,
		domains: [...service.domains],
		...(service.metered ? { metered: true } : {}),
	}));
	const domains = new Set(AI_WEB_SERVICES.flatMap((service) => service.domains));

	// Approved additions, in a stable order so the version does not change
	// with the order rows come back in.
	for (const name of Object.keys(input.additions.apps).sort()) {
		const vendor = normalizeVendor(input.additions.apps[name]);
		if (!name.trim() || !vendor || appNames.has(name.toLowerCase()) || builtInCatalogNames.has(name.toLowerCase()) || apps.length >= MAX_APPS) continue;
		appNames.add(name.toLowerCase());
		apps.push({ name: name.trim(), vendor });
	}
	for (const domain of Object.keys(input.additions.domains).sort()) {
		const vendor = normalizeVendor(input.additions.domains[domain]?.vendor || "");
		if (!vendor) continue;
		// An approved AI domain is timed in a browser, and a program other
		// than a browser reaching it is that AI product's client.
		if (!domains.has(domain) && webServices.length < MAX_SERVICES) {
			domains.add(domain);
			webServices.push({ name: domain, vendor, domains: [domain] });
		}
		if (!hosts.has(domain) && providers.length < MAX_HOSTS) {
			hosts.add(domain);
			providers.push({ provider: vendor, host: domain, app: true });
		}
	}

	// SHIELD: applications with AI built in, then a reviewer's decisions on
	// installed apps, by identifier: an AI tool joins `apps`, AI built in
	// joins `builtInApps`. An identifier is a bundle ID unless it names an
	// executable; the collector's own prefixes (uninstall:, snap:) are not
	// identifiers it matches on.
	const builtInNames = new Set([...builtInApps.map((app) => app.name.toLowerCase()), ...AI_BUILT_IN_APPS.flatMap((app) => app.names.map((n) => n.toLowerCase()))]);
	for (const name of Object.keys(input.additions.builtInApps ?? {}).sort()) {
		const vendor = normalizeVendor(input.additions.builtInApps?.[name] || name);
		if (!name.trim() || appNames.has(name.toLowerCase()) || builtInNames.has(name.toLowerCase()) || builtInApps.length >= MAX_APPS) continue;
		builtInNames.add(name.toLowerCase());
		builtInApps.push({ name: name.trim(), vendor });
	}
	for (const id of Object.keys(input.additions.installed ?? {}).sort()) {
		const decision = input.additions.installed?.[id];
		if (!decision || decision.class === "not_ai" || !DEVICE_ID.test(id) || placed.has(id)) continue;
		const exe = id.endsWith(".exe");
		const entry = { name: decision.name || id, vendor: normalizeVendor(decision.vendor || ""), ...(exe ? { exes: [id] } : { bundleIds: [id] }) };
		if (decision.class === "ai_tool" && apps.length < MAX_APPS) apps.push(entry);
		if (decision.class === "ai_built_in" && builtInApps.length < MAX_APPS) builtInApps.push(entry);
	}

	const endpoints = input.endpoints.filter((e) => !hosts.has(e.host)).map((e) => ({ host: e.host, provider: e.provider }));
	const hostPatterns = AI_HOST_PATTERNS.map((p) => ({ provider: p.provider, pattern: p.pattern, ...(p.app ? { app: true } : {}) }));
	const content = { providers, apps, webServices, endpoints, builtInApps, hostPatterns };
	return { version: devicePolicyVersion(content), ...content };
}

/** SHIELD: an identifier the collector can match (aicatalog idPattern): no prefixes, no slashes. */
const DEVICE_ID = /^[a-z0-9._ -]{1,128}$/;

/** The catalog version a machine says it holds (`?catalog=`), or null. */
export function heldCatalogVersion(url: string | undefined): string | null {
	try {
		const held = new URL(String(url)).searchParams.get("catalog");
		return held && /^[0-9a-f]{16}$/.test(held) ? held : null;
	} catch {
		return null;
	}
}

/** The block to send: the catalog, or only its version when the machine holds it already. */
export function deviceCatalogAnswer(catalog: DeviceAiCatalog, held: string | null | undefined): DeviceAiCatalogAnswer {
	if (held && held === catalog.version) return { version: catalog.version, unchanged: true };
	return catalog;
}
