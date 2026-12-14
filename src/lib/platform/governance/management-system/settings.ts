// SHIELD: internal audits and management reviews — the environment's
// settings: the management review interval and the audit frequency, in
// months (12 each until changed).

import prisma from "@/lib/prisma";
import type { SettingsChange } from "./input";
import { reviewSchedule } from "./schedule";
import { MS_LIMITS, type ManagementSystemSettingsView } from "./types";

type SettingsRow = { reviewIntervalMonths: number; auditFrequencyMonths: number; createdAt: Date };

async function lastReviewDate(tenantId: string): Promise<Date | null> {
	const last = await prisma.managementReview.findFirst({
		where: { databaseConfigId: tenantId, status: { in: ["held", "signed_off"] } },
		select: { meetingDate: true },
		orderBy: { meetingDate: "desc" },
	});
	return last?.meetingDate ?? null;
}

function view(row: SettingsRow | null, last: Date | null, now: Date): ManagementSystemSettingsView {
	const reviewIntervalMonths = row?.reviewIntervalMonths ?? MS_LIMITS.intervalDefaultMonths;
	return {
		...reviewSchedule({ reviewIntervalMonths, settingsCreatedAt: row?.createdAt ?? null, lastReviewDate: last }, now),
		auditFrequencyMonths: row?.auditFrequencyMonths ?? MS_LIMITS.intervalDefaultMonths,
	};
}

export async function readSettings(tenantId: string, now = new Date()): Promise<ManagementSystemSettingsView> {
	const [row, last] = await Promise.all([
		prisma.managementSystemSettings.findUnique({ where: { databaseConfigId: tenantId }, select: { reviewIntervalMonths: true, auditFrequencyMonths: true, createdAt: true } }),
		lastReviewDate(tenantId),
	]);
	return view(row, last, now);
}

export async function saveSettings(tenantId: string, change: SettingsChange, userId: string, now = new Date()): Promise<{ before: ManagementSystemSettingsView; after: ManagementSystemSettingsView }> {
	const before = await readSettings(tenantId, now);
	await prisma.managementSystemSettings.upsert({
		where: { databaseConfigId: tenantId },
		create: { databaseConfigId: tenantId, ...change, updatedByUserId: userId },
		update: { ...change, updatedByUserId: userId },
	});
	return { before, after: await readSettings(tenantId, now) };
}
