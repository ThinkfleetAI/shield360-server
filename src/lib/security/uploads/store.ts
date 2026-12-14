import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import {
	REPUTATION_PROVIDERS,
	mergeUploadSettings,
	signedUploads,
	storedUploadSettings,
	type ReputationProvider,
	type ScannerStatusRow,
	type SignedUploads,
	type UploadSettings,
} from "./shared";

// SHIELD: uploads — storage of upload protection settings and scanner status.
// Every read and write names the environment the route resolved from the
// session or the API key; nothing in a request names another one. The
// reputation provider's API key is stored encrypted and only ever decrypted
// here, for a lookup; no read returns it.

export type UploadSettingsView = {
	app: string;
	settings: UploadSettings;
	/** The environment's settings (an app's view shows what it inherits). */
	environment: UploadSettings;
	effective: UploadSettings;
	reputation: { provider: ReputationProvider | null; keySet: boolean };
	testId: string | null;
	updatedAt: string | null;
};

const isProvider = (v: unknown): v is ReputationProvider => typeof v === "string" && (REPUTATION_PROVIDERS as readonly string[]).includes(v);

async function rows(databaseConfigId: string, app: string) {
	const [env, own] = await Promise.all([
		prisma.uploadProtectionSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app: "" } } }),
		app ? prisma.uploadProtectionSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app } } }) : Promise.resolve(null),
	]);
	return { env, own };
}

/** One scope's settings ("" = the environment), what it inherits and what an app gets. */
export async function getUploadSettings(databaseConfigId: string, app: string): Promise<UploadSettingsView> {
	const { env, own } = await rows(databaseConfigId, app);
	const environment = storedUploadSettings(env?.settings, true);
	const settings = app ? storedUploadSettings(own?.settings, false) : environment;
	return {
		app,
		settings,
		environment,
		effective: app ? mergeUploadSettings(environment, own ? settings : null) : environment,
		reputation: { provider: isProvider(env?.reputationProvider) ? env.reputationProvider : null, keySet: !!env?.reputationKeyEnc },
		testId: env?.testId ?? null,
		updatedAt: (app ? own : env)?.updatedAt.toISOString() ?? null,
	};
}

export type ReputationChange = { provider?: ReputationProvider | null; key?: string | null };

/**
 * Replaces one scope's settings; the reputation provider and key belong to the
 * environment row. Returns the view before and after (for the audit record,
 * which never holds the key).
 */
export async function saveUploadSettings(
	databaseConfigId: string,
	app: string,
	settings: UploadSettings,
	userId: string | null,
	reputation: ReputationChange = {}
): Promise<{ before: UploadSettingsView; after: UploadSettingsView }> {
	const before = await getUploadSettings(databaseConfigId, app);
	const data: Record<string, unknown> = { settings: settings as object, updatedByUserId: userId };
	if (!app) {
		if (reputation.provider !== undefined) data.reputationProvider = reputation.provider;
		if (reputation.key !== undefined) data.reputationKeyEnc = reputation.key ? encryptValue(reputation.key) : null;
	}
	await prisma.uploadProtectionSetting.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app } },
		create: { databaseConfigId, app, ...data } as never,
		update: data,
	});
	return { before, after: await getUploadSettings(databaseConfigId, app) };
}

/** Asks every app to test its engines once (README `deepScan.testId`); returns the id. */
export async function requestConnectionTest(databaseConfigId: string, userId: string | null): Promise<string> {
	const testId = randomBytes(12).toString("base64url");
	await prisma.uploadProtectionSetting.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app: "" } },
		create: { databaseConfigId, app: "", settings: {}, testId, testRequestedAt: new Date(), updatedByUserId: userId },
		update: { testId, testRequestedAt: new Date() },
	});
	return testId;
}

/** The signed config's `uploads` block for one app; null when nobody set anything (absent from the config). */
export async function signedUploadsFor(databaseConfigId: string, app: string): Promise<SignedUploads | null> {
	const { env, own } = await rows(databaseConfigId, app);
	if (!env && !own) return null;
	const environment = storedUploadSettings(env?.settings, true);
	const effective = mergeUploadSettings(environment, own ? storedUploadSettings(own.settings, false) : null);
	return signedUploads(effective, { reputationReady: isProvider(env?.reputationProvider) && !!env?.reputationKeyEnc, testId: env?.testId ?? null });
}

/** The environment's servedDirs (the host agent watches them for executable files); [] when unset. */
export async function servedDirsFor(databaseConfigId: string): Promise<string[]> {
	const env = await prisma.uploadProtectionSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app: "" } }, select: { settings: true } });
	return storedUploadSettings(env?.settings, true).servedDirs ?? [];
}

/** The environment's reputation provider and key (decrypted), for a lookup only; null when not configured. */
export async function reputationCredentials(databaseConfigId: string): Promise<{ provider: ReputationProvider; key: string } | null> {
	const env = await prisma.uploadProtectionSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app: "" } }, select: { reputationProvider: true, reputationKeyEnc: true } });
	if (!env || !isProvider(env.reputationProvider) || !env.reputationKeyEnc) return null;
	const key = decryptValue(env.reputationKeyEnc, { logErrors: false });
	return key && key !== env.reputationKeyEnc ? { provider: env.reputationProvider, key } : null;
}

// ---- scanner status ------------------------------------------------------------------

export const SCANNER_ENGINES = ["clamav", "reputation"] as const;
export const SCANNER_STATUSES = ["ok", "unreachable", "timeout", "error"] as const;
const TEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

export type ScannerReport = { app: string; engine: string; status: string; failMode: string; since: Date; failures: number; testId: string | null };

/** A `shield360.rasp.scanner` record as it may be kept, or null (README "Scanner status"). */
export function checkScannerRecord(attrs: Record<string, unknown>, app: string | null, now = new Date()): ScannerReport | null {
	const s = (k: string) => (typeof attrs[`shield360.rasp.scanner.${k}`] === "string" ? (attrs[`shield360.rasp.scanner.${k}`] as string).trim() : "");
	const engine = s("engine");
	const status = s("status");
	if (!app || !(SCANNER_ENGINES as readonly string[]).includes(engine) || !(SCANNER_STATUSES as readonly string[]).includes(status)) return null;
	const failMode = s("fail_mode") === "closed" ? "closed" : "open";
	const since = new Date(s("since"));
	const failures = Number(s("failures") || 0);
	const testId = TEST_ID.test(s("test_id")) ? s("test_id") : null;
	return {
		app,
		engine,
		status,
		failMode,
		// A time in the future or unreadable is now.
		since: Number.isFinite(since.getTime()) && since.getTime() <= now.getTime() ? since : now,
		failures: Number.isInteger(failures) && failures >= 0 ? Math.min(failures, 1_000_000) : 0,
		testId,
	};
}

/** Keeps the last status per app and engine. Never throws. */
export async function saveScannerReports(databaseConfigId: string, reports: ScannerReport[], now = new Date()): Promise<number> {
	let kept = 0;
	for (const r of reports.slice(0, 50)) {
		try {
			const data = { status: r.status, failMode: r.failMode, since: r.since, failures: r.failures, reportedAt: now, ...(r.testId ? { testId: r.testId } : {}) };
			await prisma.uploadScannerStatus.upsert({
				where: { databaseConfigId_app_engine: { databaseConfigId, app: r.app, engine: r.engine } },
				create: { databaseConfigId, app: r.app, engine: r.engine, ...data },
				update: data,
			});
			kept++;
		} catch {
			// a status that cannot be kept is dropped; the next report replaces it
		}
	}
	return kept;
}

export async function listScannerStatus(databaseConfigId: string): Promise<ScannerStatusRow[]> {
	const rows = await prisma.uploadScannerStatus.findMany({ where: { databaseConfigId }, orderBy: [{ status: "desc" }, { app: "asc" }, { engine: "asc" }], take: 500 });
	return rows.map((r) => ({ app: r.app, engine: r.engine, status: r.status, failMode: r.failMode, since: r.since.toISOString(), failures: r.failures, testId: r.testId, reportedAt: r.reportedAt.toISOString() }));
}
