"use client";

/**
 * SHIELD: activity provenance — whether the organisation records it, and the
 * prompt to turn it on.
 *
 * `manage` (the Activity provenance page): always shown; says whether this
 * organisation records, and lets an administrator turn it on or off.
 * `prompt` (other pages that read provenance): shown only while the
 * organisation does not record, with a button for an administrator.
 *
 * Presentation only: the route checks the permission and audits the change.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

type Setting = {
	enabled: boolean;
	source: "deployment_off" | "default" | "legacy" | "organisation";
	chosen: boolean | null;
	deploymentOff: boolean;
	suggestEnable: boolean;
	canEdit: boolean;
};

const URL_PATH = "/api/organisation/provenance";

export default function ProvenanceRecordingCard({ variant = "manage", onChange }: { variant?: "manage" | "prompt"; onChange?: (enabled: boolean) => void }) {
	const m = getMessage();
	const [setting, setSetting] = useState<Setting | null>(null);
	const [failed, setFailed] = useState(false);
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		try {
			const response = await fetch(URL_PATH, { headers: getRequestHeaders({}) });
			if (!response.ok) throw new Error(String(response.status));
			setSetting(((await response.json()) as { data: Setting }).data);
			setFailed(false);
		} catch {
			setFailed(true);
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const choose = async (enabled: boolean) => {
		setSaving(true);
		try {
			const response = await fetch(URL_PATH, {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ enabled }),
			});
			if (!response.ok) throw new Error(String(response.status));
			const next = ((await response.json()) as { data: Setting }).data;
			setSetting(next);
			onChange?.(next.enabled);
			toast.success(next.enabled ? m.PROVENANCE_SETTING_TURNED_ON : m.PROVENANCE_SETTING_TURNED_OFF, { id: "provenance-setting" });
		} catch {
			toast.error(m.PROVENANCE_SETTING_SAVE_FAILED, { id: "provenance-setting" });
		} finally {
			setSaving(false);
		}
	};

	if (failed) return variant === "manage" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_SETTING_LOAD_FAILED}</p> : null;
	if (!setting) return null;
	if (variant === "prompt" && setting.enabled) return null;

	if (setting.deploymentOff) {
		return (
			<div role="status" className="rounded-lg border border-stone-200 bg-stone-50 p-4 text-sm text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
				<p className="font-medium">{m.PROVENANCE_RECORDING_DISABLED_TITLE}</p>
				<p className="mt-1 text-xs">{m.PROVENANCE_SETTING_DEPLOYMENT_OFF}</p>
			</div>
		);
	}

	if (!setting.enabled) {
		return (
			<div role="status" data-testid="provenance-prompt" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 flex-1">
						<p className="font-medium">{setting.suggestEnable ? m.PROVENANCE_PROMPT_TITLE : m.PROVENANCE_SETTING_OFF_TITLE}</p>
						<p className="mt-1 text-xs">{m.PROVENANCE_PROMPT_BODY}</p>
						<p className="mt-1 text-xs">{m.PROVENANCE_SETTING_WHAT_IS_STORED}</p>
					</div>
					{setting.canEdit ? (
						<Button size="sm" onClick={() => void choose(true)} disabled={saving}>
							{m.PROVENANCE_SETTING_TURN_ON}
						</Button>
					) : (
						<span className="text-xs">{m.PROVENANCE_SETTING_ASK_ADMIN}</span>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200 bg-white px-4 py-2.5 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
			<span>{setting.source === "default" ? m.PROVENANCE_SETTING_ON_DEFAULT : m.PROVENANCE_SETTING_ON}</span>
			{setting.canEdit ? (
				<Button size="sm" variant="outline" onClick={() => void choose(false)} disabled={saving}>
					{m.PROVENANCE_SETTING_TURN_OFF}
				</Button>
			) : null}
		</div>
	);
}
