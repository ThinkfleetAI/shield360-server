"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import type { FindingRow } from "./finding-detail";

// SHIELD: sensitive-value reveal — the full value behind one finding.
//
// Shown only for kinds an organization can choose to keep (Data retention)
// and only to roles that may reveal; the server decides everything again:
// the permission, the plan, whether the kind is kept, whether the span still
// holds the value. A reason is asked for every time. The value is shown for
// REVEAL_SECONDS and then hidden; it is never stored in the page beyond that.

const REVEALABLE = new Set(["email", "phone", "national_id", "bank_account", "payment_card"]);
export const REVEAL_SECONDS = 30;
const MIN_REASON = 5;

export default function RevealValue({ finding }: { finding: FindingRow }) {
	const m = getMessage();
	const [asking, setAsking] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const [value, setValue] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	// A different finding starts over, and a shown value hides after a while.
	useEffect(() => {
		setAsking(false);
		setReason("");
		setValue(null);
		setError(null);
	}, [finding.subject_id, finding.match_hash, finding.start]);
	useEffect(() => {
		if (value === null) return;
		const timer = setTimeout(() => setValue(null), REVEAL_SECONDS * 1000);
		return () => clearTimeout(timer);
	}, [value]);

	if (!REVEALABLE.has(finding.entity) || typeof finding.start !== "number") return null;

	const reveal = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/inspection/findings/reveal", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ subjectId: finding.subject_id, field: finding.field, start: Number(finding.start), matchHash: finding.match_hash, reason: reason.trim() }),
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok || typeof body?.data?.value !== "string") {
				setError(typeof body?.err === "string" ? body.err : m.SENSITIVE_REVEAL_FAILED);
				return;
			}
			setValue(body.data.value);
			setAsking(false);
			setReason("");
		} catch {
			setError(m.SENSITIVE_REVEAL_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<FeatureAccess access="compliance.reveal" hideWhenDenied>
			<div className="mt-2 space-y-2">
				{value !== null ? (
					<div className="flex items-center justify-between gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950">
						<span className="break-all font-mono text-sm text-stone-900 dark:text-stone-100">{value}</span>
						<Button size="sm" variant="ghost" onClick={() => setValue(null)} aria-label={m.SENSITIVE_REVEAL_HIDE}>
							<EyeOff className="h-4 w-4" />
						</Button>
					</div>
				) : null}
				{value !== null ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SENSITIVE_REVEAL_SHOWN(REVEAL_SECONDS)}</p> : null}
				{value === null && !asking ? (
					<Button size="sm" variant="outline" onClick={() => setAsking(true)}>
						<Eye className="mr-1.5 h-4 w-4" />
						{m.SENSITIVE_REVEAL_BUTTON}
					</Button>
				) : null}
				{asking ? (
					<div className="space-y-2">
						<label htmlFor="reveal-reason" className="text-xs font-medium text-stone-700 dark:text-stone-300">
							{m.SENSITIVE_REVEAL_REASON_LABEL}
						</label>
						<textarea
							id="reveal-reason"
							className="w-full rounded-sm border border-stone-300 bg-white p-2 text-sm dark:border-stone-700 dark:bg-stone-900"
							rows={2}
							maxLength={500}
							value={reason}
							onChange={(e) => setReason(e.target.value)}
						/>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.SENSITIVE_REVEAL_AUDITED}</p>
						<div className="flex justify-end gap-2">
							<Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
								{m.SENSITIVE_REVEAL_CANCEL}
							</Button>
							<Button size="sm" disabled={busy || reason.trim().length < MIN_REASON} onClick={() => void reveal()}>
								{busy ? m.SENSITIVE_REVEAL_REVEALING : m.SENSITIVE_REVEAL_BUTTON}
							</Button>
						</div>
					</div>
				) : null}
				{error ? (
					<p role="alert" className="text-xs text-red-600 dark:text-red-400">
						{error}
					</p>
				) : null}
			</div>
		</FeatureAccess>
	);
}
