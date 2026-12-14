"use client";

/**
 * SHIELD: Adoption & ROI — the minutes each kind of work is assumed to save.
 *
 * Every time-saved estimate on the page is these minutes × counted work, so
 * they are shown in full and only an administrator with costs.manage can
 * change them (the route checks and audits; this is presentation only).
 * Suggestions are offered, never applied until saved.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

type Assumptions = {
	minutesPerAction: Record<string, number>;
	updatedAt: string | null;
	actionTypes: string[];
	suggested: Record<string, number>;
	canEdit: boolean;
};

const URL_PATH = "/api/adoption/assumptions";

export default function RoiAssumptionsEditor({ onSaved }: { onSaved?: () => void }) {
	const m = getMessage();
	const [loaded, setLoaded] = useState<Assumptions | null>(null);
	const [draft, setDraft] = useState<Record<string, string>>({});
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");
	const [saving, setSaving] = useState(false);

	const adopt = (a: Assumptions) => {
		setLoaded(a);
		setDraft(Object.fromEntries(a.actionTypes.map((type) => [type, a.minutesPerAction[type] ? String(a.minutesPerAction[type]) : ""])));
	};

	const load = useCallback(async () => {
		try {
			const response = await fetch(URL_PATH, { headers: getRequestHeaders({}) });
			if (!response.ok) throw new Error(String(response.status));
			adopt(((await response.json()) as { data: Assumptions }).data);
			setState("ready");
		} catch {
			setState("error");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const save = async () => {
		if (!loaded) return;
		const minutesPerAction: Record<string, number> = {};
		for (const type of loaded.actionTypes) {
			const raw = (draft[type] || "").trim();
			if (!raw) continue;
			const value = Number(raw);
			if (!Number.isFinite(value) || value < 0) {
				toast.error(m.ADOPTION_ASSUMPTIONS_INVALID(type), { id: "adoption-assumptions" });
				return;
			}
			if (value > 0) minutesPerAction[type] = value;
		}
		setSaving(true);
		try {
			const response = await fetch(URL_PATH, {
				method: "PUT",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ minutesPerAction }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: Assumptions; err?: string };
			if (!response.ok || !body.data) throw new Error(body.err || String(response.status));
			adopt(body.data);
			toast.success(m.ADOPTION_ASSUMPTIONS_SAVED, { id: "adoption-assumptions" });
			onSaved?.();
		} catch (err) {
			toast.error(err instanceof Error && err.message && !/^\d+$/.test(err.message) ? err.message : m.ADOPTION_ASSUMPTIONS_SAVE_FAILED, { id: "adoption-assumptions" });
		} finally {
			setSaving(false);
		}
	};

	const applySuggestions = () => {
		if (!loaded) return;
		setDraft(Object.fromEntries(loaded.actionTypes.map((type) => [type, String(loaded.suggested[type] ?? "")])));
	};

	return (
		<Panel
			title={m.ADOPTION_ASSUMPTIONS_TITLE}
			actions={
				loaded?.canEdit ? (
					<div className="flex items-center gap-2">
						<Button size="sm" variant="outline" onClick={applySuggestions} disabled={saving}>
							{m.ADOPTION_ASSUMPTIONS_SUGGEST}
						</Button>
						<Button size="sm" onClick={() => void save()} disabled={saving}>
							{m.ADOPTION_ASSUMPTIONS_SAVE}
						</Button>
					</div>
				) : null
			}
		>
			{state === "loading" ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.ADOPTION_ASSUMPTIONS_LOADING}</p>
			) : state === "error" || !loaded ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">
					{m.ADOPTION_ASSUMPTIONS_LOAD_FAILED}
				</p>
			) : (
				<div className="flex flex-col gap-3">
					<p className="text-xs text-stone-500 dark:text-stone-400">{loaded.canEdit ? m.ADOPTION_ASSUMPTIONS_HELP : m.ADOPTION_ASSUMPTIONS_READ_ONLY}</p>
					<div className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
						{loaded.actionTypes.map((type) => (
							<label key={type} className="flex items-center justify-between gap-3 text-xs text-stone-700 dark:text-stone-300">
								<span>{m.ADOPTION_USE_CASE_LABEL(type)}</span>
								<span className="flex items-center gap-1.5">
									<Input
										type="number"
										min={0}
										max={480}
										step={0.5}
										inputMode="decimal"
										className="h-7 w-20 text-right text-xs"
										value={draft[type] ?? ""}
										placeholder={m.ADOPTION_ASSUMPTIONS_UNSET}
										disabled={!loaded.canEdit || saving}
										aria-label={m.ADOPTION_ASSUMPTIONS_FIELD(m.ADOPTION_USE_CASE_LABEL(type))}
										onChange={(e) => setDraft((d) => ({ ...d, [type]: e.target.value }))}
									/>
									<span className="text-stone-500 dark:text-stone-400">{m.ADOPTION_MINUTES_UNIT}</span>
								</span>
							</label>
						))}
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{loaded.updatedAt ? m.ADOPTION_ASSUMPTIONS_UPDATED(loaded.updatedAt.slice(0, 10)) : m.ADOPTION_ASSUMPTIONS_NEVER}</p>
				</div>
			)}
		</Panel>
	);
}
