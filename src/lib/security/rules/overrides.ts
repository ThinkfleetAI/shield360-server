import { createHash } from "crypto";
import type { Prisma } from "@prisma/client";
import { attackModesOf } from "@/lib/security/rasp/defaults-shared";
import type { RaspAttackType, RaspMode } from "@/lib/security/rasp/types";
import { compileRaspForApp, type RaspAppContext } from "./compile";
import type { SecurityRuleSet } from "./model";

// SHIELD: security rules engine — the settings a rule set needs changed, said
// to the person saving and written only with their confirmation.
//
// The compiler never overrides a layer's settings (compile.ts). When rules
// need one changed — an app's custom-rule mode raised from monitor to block
// so compiled blocks block, a check that is off turned to monitor so a rule
// on its findings runs — the save shows exactly that, app by app, with the
// rules that will start blocking, and is refused (409) until the request
// carries the digest of those changes. On confirmation the save writes them
// to the apps' RASP settings in the same transaction as the new version,
// and the audit record names them. Nothing changes silently.

export type AppSettingChange = {
	app: string;
	attack: RaspAttackType;
	from: RaspMode;
	to: RaspMode;
	/** The rules that need it. */
	ruleIds: string[];
	/** The rules that will start blocking in this app once it is made. */
	startsBlocking: { id: string; name: string }[];
};

/** Every app's setting changes for this rule set, against the apps' settings as they are. */
export function settingChangesFor(set: SecurityRuleSet, apps: RaspAppContext[]): AppSettingChange[] {
	const out: AppSettingChange[] = [];
	for (const ctx of apps) {
		const before = compileRaspForApp(set, ctx);
		const changes = before.rasp.settingChanges;
		if (!changes.length) continue;
		const after = compileRaspForApp(set, { ...ctx, attacks: { ...ctx.attacks, ...Object.fromEntries(changes.map((c) => [c.attack, c.to])) } });
		const starts = set.rules
			.filter((r) => r.action.type === "block" && after.results[r.id]?.status === "enforced" && before.results[r.id]?.status !== "enforced")
			.map((r) => ({ id: r.id, name: r.name }));
		for (const c of changes) out.push({ app: ctx.app, ...c, startsBlocking: c.attack === "custom_rule" ? starts : [] });
	}
	return out;
}

/** What a confirmation must name: these changes and no others. */
export function settingChangesDigest(changes: AppSettingChange[]): string {
	const key = changes.map((c) => `${c.app}\u0000${c.attack}\u0000${c.from}\u0000${c.to}`).sort();
	return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

/** The changes as the audit record keeps them: one short line (app, check, from and to; no rule contents). */
export const settingChangesLine = (changes: Pick<AppSettingChange, "app" | "attack" | "from" | "to">[]) =>
	changes
		.map((c) => `${c.app} ${c.attack} ${c.from}>${c.to}`)
		.join(", ")
		.slice(0, 250);

/**
 * Writes the changes to the apps' RASP settings inside `tx`: the app's own
 * mode for that check (an app that follows the environment defaults keeps
 * following them for everything else).
 */
export async function applySettingChanges(tx: Prisma.TransactionClient, databaseConfigId: string, changes: Pick<AppSettingChange, "app" | "attack" | "to">[], userId: string | null): Promise<void> {
	const byApp = new Map<string, Partial<Record<RaspAttackType, RaspMode>>>();
	for (const c of changes) byApp.set(c.app, { ...(byApp.get(c.app) ?? {}), [c.attack]: c.to });
	for (const [app, modes] of Array.from(byApp.entries())) {
		const row = await tx.raspSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app } }, select: { attacks: true } });
		const attacks = { ...attackModesOf(row?.attacks ?? {}), ...modes } as Prisma.InputJsonValue;
		await tx.raspSetting.upsert({
			where: { databaseConfigId_app: { databaseConfigId, app } },
			create: { databaseConfigId, app, attacks, updatedByUserId: userId },
			update: { attacks, updatedByUserId: userId },
		});
	}
}

/** A confirmation as a request carries it, checked against the changes it must name. */
export function confirmed(body: unknown, changes: AppSettingChange[]): boolean {
	if (!changes.length) return true;
	const value = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).confirmSettingChanges : undefined;
	return typeof value === "string" && value === settingChangesDigest(changes);
}
