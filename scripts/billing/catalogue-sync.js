#!/usr/bin/env node
// Base316 catalogue sync (hosted SaaS): makes the module SKUs, bundles,
// add-ons and coupons Shield360 sells exist in Base316's catalogue.
//
// The catalogue is built from the list prices in src/lib/base316/plans.ts by
// src/lib/base316/catalogue.ts, so the prices live in one place.
//
//   node scripts/billing/catalogue-sync.js              dry run (the default)
//   node scripts/billing/catalogue-sync.js --json       dry run, as JSON
//   node scripts/billing/catalogue-sync.js --apply      create what is missing
//   node scripts/billing/catalogue-sync.js --apply --publish
//
// A dry run never writes. With BASE316_API_URL and BASE316_SECRET_KEY set it
// reads Base316's plans and coupons and reports what --apply would create;
// without them it reports the whole catalogue as to be created. --apply
// needs both, creates only what is missing (by key or code), never changes or
// archives anything that exists, and creates plans unpublished unless
// --publish is given. The secret key is sent, never printed.

const path = require("path");

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const publish = args.has("--publish");
const asJson = args.has("--json");

const root = path.join(__dirname, "..", "..");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true });
const catalogue = load(path.join(root, "src/lib/base316/catalogue.ts"));
const plans = load(path.join(root, "src/lib/base316/plans.ts"));

const apiUrl = (process.env.BASE316_API_URL || "").replace(/\/$/, "");
const secretKey = process.env.BASE316_SECRET_KEY || "";
const online = Boolean(apiUrl && secretKey);

async function base316(pathname, init = {}) {
	const response = await fetch(`${apiUrl}${pathname}`, {
		method: init.method || "GET",
		headers: { "content-type": "application/json", authorization: `Bearer ${secretKey}` },
		...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
		signal: AbortSignal.timeout(15_000),
	});
	if (!response.ok) {
		const text = await response.text().catch(() => "");
		throw new Error(`Base316 ${init.method || "GET"} ${pathname} failed: HTTP ${response.status} ${text.slice(0, 200)}`);
	}
	return response.json();
}

async function existingPlanKeys() {
	const keys = new Set();
	let cursor = "";
	for (let page = 0; page < 50; page += 1) {
		const query = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
		const result = await base316(`/v1/plans?${query}`);
		for (const plan of result.data || []) if (plan && plan.key) keys.add(String(plan.key));
		cursor = result.nextCursor || result.next_cursor || "";
		if (!cursor) break;
	}
	return keys;
}

async function existingCouponCodes() {
	const result = await base316("/v1/coupons");
	return new Set((result.data || []).map((coupon) => String(coupon.code)));
}

const describePrice = (price) => {
	if (price.model === "TIERED_GRADUATED") {
		return `graduated ${price.tiers
			.map((t) => `${t.upTo === null ? "rest" : `≤${t.upTo}`}: ${t.flatAmount ? `${t.flatAmount} flat + ` : ""}${t.unitAmount ?? 0}/unit`)
			.join("; ")}`;
	}
	return `${price.model === "FLAT" ? "flat" : "per unit"} ${price.amount}`;
};

async function main() {
	const planList = catalogue.cataloguePlans();
	const couponList = catalogue.catalogueCoupons();
	if (apply && !online) {
		console.error("[ERROR] --apply needs BASE316_API_URL and BASE316_SECRET_KEY.");
		process.exit(1);
	}
	const [planKeys, couponCodes] = online ? await Promise.all([existingPlanKeys(), existingCouponCodes()]) : [new Set(), new Set()];

	const report = {
		mode: apply ? "apply" : "dry-run",
		source: online ? "compared with Base316" : "offline: Base316 not read (no BASE316_API_URL / BASE316_SECRET_KEY)",
		currency: plans.PRICE_CURRENCY,
		plans: planList.map((plan) => ({
			key: plan.key,
			action: planKeys.has(plan.key) ? "exists" : "create",
			interval: plan.interval,
			quantity: plan.quantityUnit || "1 (per organization)",
			modules: plan.modules.join("+"),
			prices: plan.prices.map(describePrice).join(" | "),
		})),
		coupons: couponList.map((coupon) => ({
			code: coupon.code,
			action: couponCodes.has(coupon.code) ? "exists" : "create",
			terms: `${coupon.percentOff}% ${coupon.duration.toLowerCase()}${coupon.durationInPeriods ? ` for ${coupon.durationInPeriods} period(s)` : ""}`,
		})),
		notApplied: [`Partner/reseller discount ${plans.PARTNER_DISCOUNT_PERCENT}%: applied by sales on the order, not a catalog object.`],
	};

	if (apply) {
		for (const plan of planList) {
			if (planKeys.has(plan.key)) continue;
			await base316("/v1/plans", { method: "POST", body: catalogue.planCreateBody(plan, publish) });
			console.log(`created plan ${plan.key}`);
		}
		for (const coupon of couponList) {
			if (couponCodes.has(coupon.code)) continue;
			await base316("/v1/coupons", { method: "POST", body: coupon });
			console.log(`created coupon ${coupon.code}`);
		}
	}

	if (asJson) {
		console.log(JSON.stringify(report, null, 2));
		return;
	}
	console.log(`Base316 catalog sync — ${report.mode} (${report.source}); amounts in ${report.currency}\n`);
	console.log("Plans:");
	for (const plan of report.plans) {
		console.log(`  ${plan.action.padEnd(6)} ${plan.key.padEnd(34)} ${plan.interval.padEnd(5)} qty=${plan.quantity.padEnd(20)} ${plan.modules.padEnd(38)} ${plan.prices}`);
	}
	console.log("\nCoupons:");
	for (const coupon of report.coupons) console.log(`  ${coupon.action.padEnd(6)} ${coupon.code.padEnd(34)} ${coupon.terms}`);
	console.log("\nNot in the catalog:");
	for (const line of report.notApplied) console.log(`  ${line}`);
	const creates = report.plans.filter((p) => p.action === "create").length + report.coupons.filter((c) => c.action === "create").length;
	console.log(`\n${creates} to create, ${report.plans.length + report.coupons.length - creates} already present.${apply ? "" : " Nothing was written (dry run)."}`);
}

// --- Self-serve plans --------------------------------------------------------
//
//   node scripts/billing/catalogue-sync.js --self-serve                    dry run
//   node scripts/billing/catalogue-sync.js --self-serve --apply            create what is missing
//   node scripts/billing/catalogue-sync.js --self-serve --apply --archive-legacy
//
// What the Billing page sells (catalogue.ts selfServePlans): Free, then
// Visibility, Attribution and Governance monthly and annual, per computer,
// each with a 14-day no-card trial that falls back to Free. Features are
// created first (the plans list them), then Free (the trials need its
// version), then the tiers. Published at once. Nothing that exists is
// changed. --archive-legacy archives the first catalogue's visibility_v1,
// attribution_v1 and governance_v1: archived, not deleted, so a subscription
// to one keeps resolving and is still read by plans.ts.

const LEGACY_SELF_SERVE_KEYS = ["visibility_v1", "attribution_v1", "governance_v1"];

async function listAll(pathname) {
	const rows = [];
	let cursor = "";
	for (let page = 0; page < 50; page += 1) {
		const query = new URLSearchParams({ limit: "100", ...(cursor ? { cursor } : {}) });
		const result = await base316(`${pathname}?${query}`);
		rows.push(...(result.data || []));
		cursor = result.nextCursor || result.next_cursor || "";
		if (!cursor) break;
	}
	return rows;
}

/** The newest published version of a plan, as Base316's GET /v1/plans/:id returns it. */
function publishedVersionId(plan) {
	const published = (plan.versions || []).filter((v) => v.status === "PUBLISHED").sort((a, b) => b.version - a.version);
	return published[0] ? published[0].id : null;
}

async function selfServe() {
	const archiveLegacy = args.has("--archive-legacy");
	const features = catalogue.SELF_SERVE_FEATURES;
	const planList = catalogue.selfServePlans();
	if (apply && !online) {
		console.error("[ERROR] --apply needs BASE316_API_URL and BASE316_SECRET_KEY.");
		process.exit(1);
	}
	const [existingFeatures, existingPlans] = online ? await Promise.all([listAll("/v1/features"), listAll("/v1/plans")]) : [[], []];
	const featureIds = Object.fromEntries(existingFeatures.map((f) => [String(f.key), String(f.id)]));
	const planByKey = Object.fromEntries(existingPlans.map((p) => [String(p.key), p]));
	const legacy = LEGACY_SELF_SERVE_KEYS.filter((key) => planByKey[key] && !planByKey[key].archivedAt);

	console.log(`Base316 self-serve plans — ${apply ? "apply" : "dry-run"} (${online ? "compared with Base316" : "offline"}); amounts in ${plans.PRICE_CURRENCY}\n`);
	console.log("Features:");
	for (const f of features) console.log(`  ${featureIds[f.key] ? "exists" : "create"} ${f.key.padEnd(26)} ${f.name}`);
	console.log("\nPlans:");
	for (const p of planList) {
		const price = p.prices.length ? `${p.prices[0].amount} per computer / ${p.interval === "MONTH" ? "month" : "year"}` : "free";
		const trial = p.trial ? `${p.trial.days}-day trial, no card, then ${p.trial.fallbackKey}` : "no trial";
		console.log(`  ${planByKey[p.key] ? "exists" : "create"} ${p.key.padEnd(22)} ${p.name.padEnd(12)} ${price.padEnd(28)} ${trial.padEnd(36)} ${p.modules.join("+") || "-"}`);
	}
	console.log(`\nLegacy plans: ${legacy.length ? legacy.map((k) => `${archiveLegacy ? "archive" : "keep"} ${k}`).join(", ") : "none live"}`);

	if (!apply) {
		console.log("\nNothing was written (dry run).");
		return;
	}
	for (const f of features) {
		if (featureIds[f.key]) continue;
		const created = await base316("/v1/features", { method: "POST", body: { key: f.key, name: f.name, description: f.description, type: "BOOLEAN" } });
		featureIds[f.key] = String(created.id);
		console.log(`created feature ${f.key}`);
	}
	let freeVersionId = null;
	for (const p of planList) {
		let plan = planByKey[p.key];
		if (!plan) {
			plan = await base316("/v1/plans", { method: "POST", body: catalogue.selfServePlanCreateBody(p, featureIds, freeVersionId) });
			console.log(`created plan ${p.key}`);
		}
		if (p.key === plans.FREE_PLAN_KEY) {
			freeVersionId = publishedVersionId(await base316(`/v1/plans/${encodeURIComponent(plan.id)}`));
			if (!freeVersionId) throw new Error("The Free plan has no published version for the trials to fall back to.");
		}
	}
	if (archiveLegacy) {
		for (const key of legacy) {
			await base316(`/v1/plans/${encodeURIComponent(planByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived plan ${key}`);
		}
	}
}

// --- SaaS base tiers + add-ons ---------------------------------------------
//
//   node scripts/billing/catalogue-sync.js --saas                          dry run
//   node scripts/billing/catalogue-sync.js --saas --apply                  create what is missing
//   node scripts/billing/catalogue-sync.js --saas --apply --archive-superseded --archive-addon-plans
//   node scripts/billing/catalogue-sync.js --saas --apply --reprice-addons   also reprice existing SECURITY addons
//   node scripts/billing/catalogue-sync.js --saas --apply --archive-four-pillar  archive the legacy plans and add-ons
//
// SHIELD: security-first pricing (2026-11-20) supersedes what follows: since
// then --apply creates only the security catalog (see "what --saas does now"
// above saas()); the legacy plans, add-ons and versions below are reported,
// never created, changed or repriced. The history is kept for reference.
//
// What the Billing page sells on the hosted product: Free, Team and Business
// (monthly and annual) as plans (catalogue.ts saasPlans), and the quantity
// add-ons for apps, computers, telemetry and logs as Base316 ADDONS on the same
// subscription (catalogue.ts saasAddons; Base316 allows one live subscription
// per customer, so an add-on plan would replace the base plan). Base316 is the
// source of truth for the prices and the included amounts, so this only seeds
// them: features first (quantity features carry the amounts as entitlements),
// then Free (the trials fall back to it), then the tiers, published, then the
// addons — recurring, per unit, self-serve, on the Team and Business plans of
// their period, granting their allowance per unit. Nothing that exists is
// changed (an addon key is taken even when archived).
//
// --archive-superseded archives the per-computer self-serve plans
// (visibility_*, attribution_*, governance_* and their `free`).
// --archive-addon-plans archives any `extra_*` PLAN still published (the first
// SaaS catalogue made the add-ons plans; they were archived in prod on
// 2026-10-29, so this normally finds none). Archived, never deleted, so a
// subscription to one keeps resolving. Both are idempotent.
//
// --reprice-addons sets the amount (and description) of every existing,
// unarchived `extra_*` addon whose amount differs from catalogue.ts
// (PATCH /v1/addons/:id). Base316 charges the new amount from each holder's
// next invoice; the period already invoiced stands. Only the amount and the
// description are changed, never the model, the entitlements or the plans.
// Used for the 2026-11-03 price cuts (telemetry $10 to $1, logs $10 to $5).
// The module add-ons (extra_cost_*, extra_compliance_*, extra_security_*,
// extra_governance_*, 2026-11-03) are created by --apply like any missing addon.
//
// SHIELD: four-pillar billing (2026-11-18):
//   --apply also creates the usage meters (POST /v1/meters) and their METERED
//   features, the Engineering, Compliance & Risk and All-four add-ons, and a
//   new published version of saas_team_monthly and saas_business_monthly
//   that prices the meters above the included amounts (catalogue.ts
//   saasPillarVersionBody), with propagation AUTO: existing subscribers stay
//   on the version they bought. A plan whose newest published version already
//   prices every meter gets no new one.
//   --archive-legacy-addons archives extra_compliance_* and extra_governance_*
//   (DELETE /v1/addons/:id): holders keep them and what they grant; nobody can
//   newly attach them.
//   --update-addon-text sets the name and description of every existing,
//   unarchived `extra_*` addon whose text differs (PATCH /v1/addons/:id, name
//   and description only, never the amount): extra_cost_* reads Finance,
//   extra_apps_* Extra protected app.

const describeEntitlement = (e) =>
	e.limit !== undefined
		? `${e.feature}=${e.limit === null ? "unlimited" : e.limit}${e.limitPerUnit ? "/unit" : ""}${e.resetInterval ? "/mo" : ""}`
		: e.feature;

async function listAddons() {
	const result = await base316("/v1/addons?includeArchived=true");
	return result.data || [];
}

// SHIELD: security-first pricing (2026-11-20) — what --saas does now:
//   dry run      lists every meter, feature, plan, add-on and metered version,
//                legacy and security, with what --apply would do to each.
//   --apply      creates the missing meters and features, the security plans
//                (security_free first: the trials fall back to it), the
//                standalone products, the security add-ons and plugins, then
//                publishes the metered version of each paid security plan
//                (propagation AUTO, refused unless propagationSafety passes,
//                stopped if Base316 reports anyone moved). The LEGACY plans,
//                add-ons and four-pillar versions are reported only: never
//                created, changed or published any more.
//   --archive-four-pillar   archives the legacy SaaS plans (saas_*) and their
//                add-ons (extra_apps|computers|spans|logs and the four-pillar
//                extra_engineering|security|cost|compliance_risk|bundle_all):
//                holders keep them and what they grant; nobody can newly buy them.
//   --reprice-addons        reprices only the SECURITY add-ons whose amount
//                differs. It never touches a legacy add-on: repricing one
//                would reprice every current holder and break grandfathering.

async function saas() {
	const archiveSuperseded = args.has("--archive-superseded");
	const archiveAddonPlans = args.has("--archive-addon-plans");
	const repriceAddons = args.has("--reprice-addons");
	const archiveLegacyAddons = args.has("--archive-legacy-addons");
	const archiveFourPillar = args.has("--archive-four-pillar");
	const updateAddonText = args.has("--update-addon-text");
	const meterList = [...catalogue.saasMeters(), ...catalogue.marketplaceMeters()];
	const features = [...catalogue.saasFeatures(), ...catalogue.marketplaceFeatures()];
	const marketplacePlan = catalogue.marketplacePlan();
	const legacyPlans = catalogue.saasPlans();
	const securityPlans = catalogue.securityPlans();
	const standalonePlans = catalogue.standalonePlans();
	const legacyAddons = catalogue.saasAddons();
	const securityAddons = catalogue.securityAddons();
	if (apply && !online) {
		console.error("[ERROR] --apply needs BASE316_API_URL and BASE316_SECRET_KEY.");
		process.exit(1);
	}
	const [existingFeatures, existingPlans, existingAddons, existingMeters] = online
		? await Promise.all([listAll("/v1/features"), listAll("/v1/plans"), listAddons(), listAll("/v1/meters")])
		: [[], [], [], []];
	const meterIds = Object.fromEntries(existingMeters.map((m) => [String(m.key), String(m.id)]));
	const featureIds = Object.fromEntries(existingFeatures.map((f) => [String(f.key), String(f.id)]));
	const planByKey = Object.fromEntries(existingPlans.map((p) => [String(p.key), p]));
	const addonByKey = Object.fromEntries(existingAddons.map((a) => [String(a.key), a]));
	const live = (keys) => keys.filter((key) => planByKey[key] && !planByKey[key].archivedAt);
	const superseded = live(catalogue.SUPERSEDED_SELF_SERVE_KEYS);
	const addonPlans = live(catalogue.SUPERSEDED_ADD_ON_PLAN_KEYS);
	const legacySaasPlans = live(catalogue.LEGACY_SAAS_PLAN_KEYS);
	const legacyFourPillarAddons = catalogue.LEGACY_FOUR_PILLAR_ADD_ON_KEYS.filter((key) => addonByKey[key] && !addonByKey[key].archivedAt);
	const counts = { create: 0, publish: 0, exists: 0, archive: 0, legacy: 0 };
	const tally = (action) => {
		if (action.startsWith("create")) counts.create += 1;
		else if (action.startsWith("publish")) counts.publish += 1;
		else if (action.startsWith("archive")) counts.archive += 1;
		else if (action.startsWith("legacy")) counts.legacy += 1;
		else counts.exists += 1;
		return action;
	};

	console.log(`Base316 SaaS catalog — ${apply ? "apply" : "dry-run"} (${online ? "compared with Base316" : "offline: Base316 not read"}); amounts in ${plans.PRICE_CURRENCY}\n`);
	console.log("Meters:");
	for (const m of meterList) console.log(`  ${tally(meterIds[m.key] ? "exists" : "create").padEnd(6)} ${m.key.padEnd(26)} ${m.aggregation.padEnd(4)} ${m.eventName.padEnd(30)} ${m.unit}`);
	console.log("\nFeatures:");
	for (const f of features) console.log(`  ${tally(featureIds[f.key] ? "exists" : "create").padEnd(6)} ${f.key.padEnd(24)} ${f.type.padEnd(8)} ${f.name}`);

	const describePlan = (p) => {
		const unit = p.interval === "MONTH" ? "month" : "year";
		const price = p.prices.length ? `${p.prices[0].amount} ${p.prices[0].model === "FLAT" ? "flat" : "per unit"} / ${unit}` : "free";
		const trial = p.trial ? `${p.trial.days}-day trial, no card, then ${p.trial.fallbackKey}` : "no trial";
		return `${p.name.padEnd(22)} ${price.padEnd(26)} ${trial.padEnd(46)} ${p.entitlements.map(describeEntitlement).join(" ")}`;
	};
	const planAction = (key) => (planByKey[key] ? (planByKey[key].archivedAt ? "exists (archived)" : "exists") : "create");
	console.log("\nSecurity plans (new, 2026-11-20):");
	for (const p of securityPlans) console.log(`  ${tally(planAction(p.key)).padEnd(6)} ${p.key.padEnd(28)} ${describePlan(p)}`);
	console.log("\nStandalone products (marketplaces; per unit):");
	for (const p of [...standalonePlans, marketplacePlan]) console.log(`  ${tally(planAction(p.key)).padEnd(6)} ${p.key.padEnd(28)} ${describePlan(p)}`);
	console.log(`  note   ${marketplacePlan.key}: its metered version prices shield360.edge_instance_hours at ${plans.EDGE_MARKETPLACE_HOURLY_USD} USD per instance-hour (the events Edge's marketplace metering already sends); those instances are not counted again as Security Edge instances.`);
	console.log("\nLegacy plans (grandfathered; never created or changed):");
	for (const p of legacyPlans) {
		const existing = planByKey[p.key];
		const action = !online ? "legacy (not read offline)" : !existing ? "legacy (absent; not created)" : existing.archivedAt ? "exists (archived)" : archiveFourPillar ? "archive" : "legacy (kept)";
		console.log(`  ${tally(action)} ${p.key}`);
	}

	const addonAction = (a, repriceable) => {
		const existing = addonByKey[a.key];
		if (!existing) return repriceable ? "create" : !online ? "legacy (not read offline)" : "legacy (absent; not created)";
		if (existing.archivedAt) return "exists (archived)";
		if (repriceable && Number(existing.amount) !== Number(a.amount)) return `${repriceAddons ? "reprice" : "differs"} ${Number(existing.amount)} -> ${a.amount}`;
		if (!repriceable) return archiveFourPillar && catalogue.LEGACY_FOUR_PILLAR_ADD_ON_KEYS.includes(a.key) ? "archive" : "legacy (kept)";
		return "exists";
	};
	const describeAddon = (a) => {
		const price = `${a.amount} ${a.model === "FLAT" ? "flat" : "per unit"} / ${a.interval === "MONTH" ? "month" : "year"}`;
		return `${a.name.padEnd(22)} ${price.padEnd(26)} on ${a.planKeys.join("+").padEnd(80)} ${a.entitlements.map(describeEntitlement).join(" ")}`;
	};
	console.log("\nSecurity add-ons and plugins (Base316 addons on the subscription, self-serve):");
	for (const a of securityAddons) console.log(`  ${tally(addonAction(a, true)).padEnd(6)} ${a.key.padEnd(34)} ${describeAddon(a)}`);
	console.log(`  note   All three plugins: ${plans.PLUGIN_BUNDLE_MONTHLY.toFixed(2)} USD a month, ${Math.round(plans.PLUGIN_BUNDLE_DISCOUNT * 100)}% off ${(plans.PLUGIN_MONTHLY.plugin_engineering + plans.PLUGIN_MONTHLY.plugin_finance + plans.PLUGIN_MONTHLY.plugin_compliance_risk).toFixed(2)}; never held with a single plugin.`);
	console.log("\nLegacy add-ons (grandfathered; never created, changed or repriced):");
	for (const a of legacyAddons) console.log(`  ${tally(addonAction(a, false))} ${a.key}`);
	const textDiffers = (a) => {
		const existing = addonByKey[a.key];
		return Boolean(existing && !existing.archivedAt && (existing.name !== a.name || existing.description !== a.description));
	};
	if (online) {
		const stale = securityAddons.filter(textDiffers).map((a) => a.key);
		console.log(`\nAdd-on text: ${stale.length ? `${updateAddonText ? "update" : "differs"} ${stale.join(", ")}` : "up to date"}`);
	}
	const legacyModuleAddons = catalogue.LEGACY_MODULE_ADD_ON_KEYS.filter((key) => addonByKey[key] && !addonByKey[key].archivedAt);
	console.log(`Legacy module add-ons (2026-11-03): ${online ? (legacyModuleAddons.length ? legacyModuleAddons.map((k) => `${archiveLegacyAddons ? "archive" : "keep"} ${k}`).join(", ") : "none live") : `not read offline (${catalogue.LEGACY_MODULE_ADD_ON_KEYS.join(", ")})`}`);

	// The metered versions of the paid security plans: published once each plan exists.
	const versionPlans = {};
	if (online) {
		for (const key of [...catalogue.SECURITY_VERSION_PLAN_KEYS, ...catalogue.SAAS_PILLAR_VERSION_PLAN_KEYS]) {
			if (!planByKey[key]) continue;
			const detail = await base316(`/v1/plans/${encodeURIComponent(planByKey[key].id)}`);
			const published = (detail.versions || []).filter((v) => v.status === "PUBLISHED").sort((a, b) => b.version - a.version)[0] || null;
			const keys = catalogue.SECURITY_VERSION_PLAN_KEYS.includes(key) ? catalogue.SECURITY_METERED_FEATURE_KEYS : catalogue.SAAS_METERED_FEATURE_KEYS;
			versionPlans[key] = { id: String(planByKey[key].id), metered: catalogue.versionHasMeteredPrices(published, featureIds, keys), detail };
		}
	}
	console.log("\nMetered versions of the security plans (propagation AUTO; overage per covered type and Engineering usage):");
	for (const key of catalogue.SECURITY_VERSION_PLAN_KEYS) {
		const prices = catalogue.securityPlans().find((p) => p.key === key);
		const annual = prices && prices.interval === "YEAR";
		const rates = plans.SECURITY_METER_ORDER.map((id) => `${id} ${catalogue.meteredUnitPriceFor(id, annual, "security")}`).join(", ");
		let action = !online ? "publish (after the plan; not read offline)" : versionPlans[key] ? (versionPlans[key].metered ? "exists" : "publish") : "publish (after the plan is created)";
		if (online && versionPlans[key] && !versionPlans[key].metered) {
			let body = null;
			try {
				body = catalogue.securityVersionBody(key, featureIds, "pv_check");
			} catch {
				// The features do not exist yet: --apply creates them first and checks again.
			}
			const safety = body ? catalogue.propagationSafety(versionPlans[key].detail, body) : { ok: true };
			if (!safety.ok) action = `REFUSED: ${safety.reason}`;
		}
		console.log(`  ${tally(action)} ${key.padEnd(30)} ${rates}`);
	}
	{
		let action = !online ? "publish (after the plan; not read offline)" : "publish (after the plan is created)";
		if (online && planByKey[marketplacePlan.key]) {
			const detail = await base316(`/v1/plans/${encodeURIComponent(planByKey[marketplacePlan.key].id)}`);
			const published = (detail.versions || []).filter((v) => v.status === "PUBLISHED").sort((a, b) => b.version - a.version)[0] || null;
			versionPlans[marketplacePlan.key] = { id: String(planByKey[marketplacePlan.key].id), metered: catalogue.versionHasMeteredPrices(published, featureIds, [plans.EDGE_MARKETPLACE_METERS.instanceHours.feature]), detail };
			action = versionPlans[marketplacePlan.key].metered ? "exists" : "publish";
		}
		console.log(`  ${tally(action)} ${marketplacePlan.key.padEnd(30)} edge instance-hours ${plans.EDGE_MARKETPLACE_HOURLY_USD}`);
	}
	console.log(
		`Legacy four-pillar versions (never published any more): ${catalogue.SAAS_PILLAR_VERSION_PLAN_KEYS.map((key) => `${key} ${online ? (versionPlans[key] ? (versionPlans[key].metered ? "metered" : "unmetered") : "absent") : "not read offline"}`).join(", ")}`
	);
	const offline = (keys) => `not read offline (${keys.join(", ")})`;
	const describe = (found, archiving) => (found.length ? found.map((k) => `${archiving ? "archive" : "keep"} ${k}`).join(", ") : "none live");
	console.log(`\nSuperseded per-computer plans: ${online ? describe(superseded, archiveSuperseded) : offline(catalogue.SUPERSEDED_SELF_SERVE_KEYS)}`);
	console.log(`Add-on plans (replaced by addons): ${online ? describe(addonPlans, archiveAddonPlans) : offline(catalogue.SUPERSEDED_ADD_ON_PLAN_KEYS)}`);
	console.log(`\nSummary: ${counts.create} to create, ${counts.publish} versions to publish, ${counts.archive} to archive, ${counts.exists} already present, ${counts.legacy} legacy kept as they are.`);

	if (!apply) {
		console.log("\nNothing was written (dry run).");
		return;
	}
	for (const m of meterList) {
		if (meterIds[m.key]) continue;
		const created = await base316("/v1/meters", { method: "POST", body: m });
		meterIds[m.key] = String(created.id);
		console.log(`created meter ${m.key}`);
	}
	for (const f of features) {
		if (featureIds[f.key]) continue;
		if (f.meter && !meterIds[f.meter]) throw new Error(`No Base316 meter ${f.meter} for ${f.key}`);
		const created = await base316("/v1/features", {
			method: "POST",
			body: { key: f.key, name: f.name, description: f.description, type: f.type, ...(f.meter ? { meterId: meterIds[f.meter] } : {}) },
		});
		featureIds[f.key] = String(created.id);
		console.log(`created feature ${f.key}`);
	}
	let securityFreeVersionId = null;
	const planIds = Object.fromEntries(Object.entries(planByKey).map(([key, p]) => [key, String(p.id)]));
	// Security Free first: the trials fall back to it.
	for (const p of [...securityPlans, ...standalonePlans, marketplacePlan]) {
		let plan = planByKey[p.key];
		if (!plan) {
			plan = await base316("/v1/plans", { method: "POST", body: catalogue.saasPlanCreateBody(p, featureIds, securityFreeVersionId) });
			planIds[p.key] = String(plan.id);
			console.log(`created plan ${p.key}`);
		}
		if (p.key === plans.SECURITY_FREE_PLAN_KEY) {
			securityFreeVersionId = publishedVersionId(await base316(`/v1/plans/${encodeURIComponent(plan.id)}`));
			if (!securityFreeVersionId) throw new Error("The Security Free plan has no published version for the trials to fall back to.");
		}
	}
	for (const a of securityAddons) {
		if (addonByKey[a.key]) continue;
		await base316("/v1/addons", { method: "POST", body: catalogue.saasAddonCreateBody(a, featureIds, planIds) });
		console.log(`created addon ${a.key}`);
	}
	// The metered versions, after Free. Refused unless it is certain nobody moves
	// (catalogue.ts propagationSafety); stopped at once if Base316 says anyone moved.
	for (const key of catalogue.SECURITY_VERSION_PLAN_KEYS) {
		const planId = planIds[key];
		if (!planId || (versionPlans[key] && versionPlans[key].metered)) continue;
		const body = catalogue.securityVersionBody(key, featureIds, securityFreeVersionId);
		const detail = await base316(`/v1/plans/${encodeURIComponent(planId)}`);
		if (catalogue.versionHasMeteredPrices((detail.versions || []).filter((v) => v.status === "PUBLISHED").sort((a, b) => b.version - a.version)[0], featureIds, catalogue.SECURITY_METERED_FEATURE_KEYS)) continue;
		const safety = catalogue.propagationSafety(detail, body);
		if (!safety.ok) throw new Error(`refusing to publish a metered version of ${key}: ${safety.reason}`);
		const answer = await base316(`/v1/plans/${encodeURIComponent(planId)}/versions`, { method: "POST", body });
		const outcome = catalogue.propagationOutcome(answer);
		if (!outcome.ok) throw new Error(`published a metered version of ${key}, but ${outcome.reason}. Stopped: no further version is published.`);
		console.log(`published metered version of ${key} (propagation AUTO, resolved ${outcome.policy || "GRANDFATHER"}: nobody moved)`);
	}
	if (planIds[marketplacePlan.key] && !(versionPlans[marketplacePlan.key] && versionPlans[marketplacePlan.key].metered)) {
		const planId = planIds[marketplacePlan.key];
		const body = catalogue.marketplaceVersionBody(featureIds);
		const detail = await base316(`/v1/plans/${encodeURIComponent(planId)}`);
		const safety = catalogue.propagationSafety(detail, body);
		if (!safety.ok) throw new Error(`refusing to publish the metered version of ${marketplacePlan.key}: ${safety.reason}`);
		const outcome = catalogue.propagationOutcome(await base316(`/v1/plans/${encodeURIComponent(planId)}/versions`, { method: "POST", body }));
		if (!outcome.ok) throw new Error(`published the metered version of ${marketplacePlan.key}, but ${outcome.reason}.`);
		console.log(`published metered version of ${marketplacePlan.key}`);
	}
	if (updateAddonText) {
		for (const a of securityAddons) {
			if (!textDiffers(a)) continue;
			await base316(`/v1/addons/${encodeURIComponent(addonByKey[a.key].id)}`, { method: "PATCH", body: { name: a.name, description: a.description } });
			console.log(`updated addon text ${a.key}`);
		}
	}
	if (archiveLegacyAddons) {
		for (const key of legacyModuleAddons) {
			await base316(`/v1/addons/${encodeURIComponent(addonByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived addon ${key}`);
		}
	}
	if (archiveFourPillar) {
		for (const key of legacyFourPillarAddons) {
			await base316(`/v1/addons/${encodeURIComponent(addonByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived addon ${key}`);
		}
		for (const key of legacySaasPlans) {
			await base316(`/v1/plans/${encodeURIComponent(planByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived plan ${key}`);
		}
	}
	if (repriceAddons) {
		// SECURITY add-ons only: a legacy add-on is never repriced (grandfathering).
		for (const a of securityAddons) {
			const existing = addonByKey[a.key];
			if (!existing || existing.archivedAt || Number(existing.amount) === Number(a.amount)) continue;
			await base316(`/v1/addons/${encodeURIComponent(existing.id)}`, { method: "PATCH", body: { amount: a.amount, description: a.description } });
			console.log(`repriced addon ${a.key}: ${Number(existing.amount)} -> ${a.amount}`);
		}
	}
	if (archiveSuperseded) {
		for (const key of superseded) {
			await base316(`/v1/plans/${encodeURIComponent(planByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived plan ${key}`);
		}
	}
	if (archiveAddonPlans) {
		for (const key of addonPlans) {
			await base316(`/v1/plans/${encodeURIComponent(planByKey[key].id)}`, { method: "DELETE" });
			console.log(`archived plan ${key}`);
		}
	}
}

(args.has("--saas") ? saas() : args.has("--self-serve") ? selfServe() : main()).catch((error) => {
	console.error(`[ERROR] ${error.message || error}`);
	process.exit(1);
});
