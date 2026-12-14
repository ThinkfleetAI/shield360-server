"use client";

/**
 * SHIELD: Settings → Data retention → AI security findings. How long the
 * findings of apps' AI security checks are kept: the organisation's period
 * and each environment's shorter one. The server checks the permission and
 * the narrowing rule, stamps the period on each new finding and queues the
 * purge of older ones when a period gets shorter; this screen presents it.
 */

import { useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import { AI_SECURITY_RETENTION_OPTIONS, DEFAULT_AI_SECURITY_RETENTION_DAYS } from "@/lib/platform/retention/ai-security-retention";
import { getRequestHeaders } from "@/utils/api";
import { SELECT_CLASSES } from "../alerts/parts";

export type AiSecurityRetentionView = {
	organisationDays: number | null;
	effectiveDays: number;
	environments: { databaseConfigId: string; name: string; projectName: string | null; overrideDays: number | null; effectiveDays: number }[];
};

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const HELP = "text-xs text-stone-500 dark:text-stone-400";

export default function AiSecurityRetentionSettings<V extends { aiSecurityRetention: AiSecurityRetentionView }>({
	view,
	canEdit,
	onSaved,
}: {
	view: V;
	canEdit: boolean;
	onSaved: (saved: V) => void;
}) {
	const m = getMessage();
	const r = view.aiSecurityRetention;
	const [saving, setSaving] = useState<string | null>(null);

	const put = async (url: string, days: number | null, key: string) => {
		setSaving(key);
		try {
			const res = await fetch(url, { method: "PUT", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ days }) });
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(typeof body?.err === "string" ? body.err : m.OPERATION_FAILED);
			toast.success(m.AI_SECURITY_RETENTION_SAVED(Number(body?.data?.purgesQueued) || 0));
			onSaved(body.data as V);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.OPERATION_FAILED);
		} finally {
			setSaving(null);
		}
	};

	const value = (days: number | null) => (days === null ? "" : String(days));
	const parse = (v: string) => (v === "" ? null : Number(v));

	return (
		<section id="ai-security-retention" className={SECTION} aria-labelledby="retention-ai-security">
			<div className="space-y-1">
				<h2 id="retention-ai-security" className={HEADING}>
					{m.AI_SECURITY_RETENTION_TITLE}
				</h2>
				<p className={HELP}>{m.AI_SECURITY_RETENTION_INTRO}</p>
			</div>
			<label className="flex flex-wrap items-center gap-3 text-sm text-stone-800 dark:text-stone-200">
				<span className="w-40 font-medium">{m.AI_SECURITY_RETENTION_ORGANISATION}</span>
				<select
					aria-label={`${m.AI_SECURITY_RETENTION_TITLE}: ${m.AI_SECURITY_RETENTION_ORGANISATION}`}
					className={SELECT_CLASSES}
					value={value(r.organisationDays)}
					disabled={!canEdit || saving !== null}
					onChange={(e) => void put("/api/data-retention/ai-security", parse(e.target.value), "org")}
				>
					<option value="">{m.AI_SECURITY_RETENTION_DEFAULT(DEFAULT_AI_SECURITY_RETENTION_DAYS)}</option>
					{AI_SECURITY_RETENTION_OPTIONS.map((d) => (
						<option key={d} value={d}>
							{m.AI_SECURITY_RETENTION_OPTION(d)}
						</option>
					))}
				</select>
			</label>
			{r.environments.length ? (
				<div className="space-y-2">
					<h3 className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.AI_SECURITY_RETENTION_ENVIRONMENTS}</h3>
					{r.environments.map((env) => (
						<label key={env.databaseConfigId} className="flex flex-wrap items-center gap-3 text-sm text-stone-800 dark:text-stone-200">
							<span className="w-40 truncate">
								{env.projectName ? `${env.projectName} · ` : ""}
								{env.name}
							</span>
							<select
								aria-label={`${m.AI_SECURITY_RETENTION_TITLE}: ${env.name}`}
								className={SELECT_CLASSES}
								value={value(env.overrideDays)}
								disabled={!canEdit || saving !== null}
								onChange={(e) => void put(`/api/data-retention/ai-security/environments/${encodeURIComponent(env.databaseConfigId)}`, parse(e.target.value), env.databaseConfigId)}
							>
								<option value="">{m.AI_SECURITY_RETENTION_FOLLOW(r.effectiveDays)}</option>
								{AI_SECURITY_RETENTION_OPTIONS.filter((d) => d < r.effectiveDays).map((d) => (
									<option key={d} value={d}>
										{m.AI_SECURITY_RETENTION_OPTION(d)}
									</option>
								))}
							</select>
						</label>
					))}
				</div>
			) : null}
		</section>
	);
}
