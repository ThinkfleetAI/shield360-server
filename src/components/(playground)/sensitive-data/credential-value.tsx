"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Eye, EyeOff, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import type { FindingRow } from "./finding-detail";

// SHIELD: credential findings — the credential behind one finding.
//
// A credential finding keeps no character of its value. Whether it can be
// viewed is the server's answer (POST /api/inspection/findings/credential):
// only from Shield360's credential store, where the organization chose
// "Store credentials", and only for a role with "View captured credentials".
// The drawer always says which of those is missing rather than showing
// nothing. Viewing asks for a reason every time, is recorded in the audit
// log without the value, and the value is shown for REVEAL_SECONDS only.

const CREDENTIAL_ENTITIES = new Set(["credential", "api_key", "private_key", "jwt"]);
export const REVEAL_SECONDS = 30;
const MIN_REASON = 5;
const DATA_RETENTION_HREF = "/settings/data-retention";

type Status =
	| { state: "checking" }
	| { state: "stored"; token: string }
	| { state: "not_kept" | "not_captured" | "gone" | "forbidden" }
	| { state: "error"; message: string };

const TEXT = "text-xs text-stone-500 dark:text-stone-400";

export const isCredentialFinding = (finding: Pick<FindingRow, "entity">) => CREDENTIAL_ENTITIES.has(finding.entity);

export default function CredentialValue({ finding }: { finding: FindingRow }) {
	const m = getMessage();
	const [status, setStatus] = useState<Status>({ state: "checking" });
	const [asking, setAsking] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const [value, setValue] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const applies = isCredentialFinding(finding) && typeof finding.start === "number";

	const target = { subjectId: finding.subject_id, field: finding.field, start: Number(finding.start), matchHash: finding.match_hash };

	useEffect(() => {
		setAsking(false);
		setReason("");
		setValue(null);
		setError(null);
		if (!applies) return;
		let live = true;
		setStatus({ state: "checking" });
		(async () => {
			try {
				const res = await fetch("/api/inspection/findings/credential", {
					method: "POST",
					cache: "no-store",
					headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
					body: JSON.stringify(target),
				});
				const body = await res.json().catch(() => ({}));
				if (!live) return;
				if (res.status === 403) return setStatus({ state: "forbidden" });
				const state = body?.data?.state;
				if (!res.ok || typeof state !== "string") return setStatus({ state: "error", message: typeof body?.err === "string" ? body.err : m.FINDING_CREDENTIAL_FAILED });
				if (state === "stored") return setStatus({ state: "stored", token: String(body.data.token ?? "") });
				if (state === "not_kept" || state === "not_captured" || state === "gone") return setStatus({ state });
				setStatus({ state: "error", message: m.FINDING_CREDENTIAL_FAILED });
			} catch {
				if (live) setStatus({ state: "error", message: m.FINDING_CREDENTIAL_FAILED });
			}
		})();
		return () => {
			live = false;
		};
		// The finding's identity is what matters; `target` is rebuilt from it each render.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [applies, finding.subject_id, finding.field, finding.start, finding.match_hash]);

	useEffect(() => {
		if (value === null) return;
		const timer = setTimeout(() => setValue(null), REVEAL_SECONDS * 1000);
		return () => clearTimeout(timer);
	}, [value]);

	if (!applies) return null;

	const reveal = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/inspection/findings/credential/reveal", {
				method: "POST",
				cache: "no-store",
				headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
				body: JSON.stringify({ ...target, reason: reason.trim() }),
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok || typeof body?.data?.value !== "string") {
				setError(typeof body?.err === "string" ? body.err : m.CAPTURED_CREDENTIAL_REVEAL_FAILED);
				return;
			}
			setValue(body.data.value);
			setAsking(false);
			setReason("");
		} catch {
			setError(m.CAPTURED_CREDENTIAL_REVEAL_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="mt-2 space-y-2" data-testid="credential-value">
			<p className={TEXT}>{m.FINDING_CREDENTIAL_SAMPLE_NOTE}</p>
			{status.state === "checking" ? <p className={TEXT}>{m.FINDING_CREDENTIAL_CHECKING}</p> : null}
			{status.state === "forbidden" ? <p className={TEXT}>{m.FINDING_CREDENTIAL_FORBIDDEN}</p> : null}
			{status.state === "not_captured" ? <p className={TEXT}>{m.FINDING_CREDENTIAL_NOT_CAPTURED}</p> : null}
			{status.state === "gone" ? <p className={TEXT}>{m.SENSITIVE_REVEAL_GONE}</p> : null}
			{status.state === "error" ? (
				<p role="alert" className="text-xs text-red-600 dark:text-red-400">
					{status.message}
				</p>
			) : null}
			{status.state === "not_kept" ? (
				<p className={TEXT}>
					{m.FINDING_CREDENTIAL_NOT_KEPT}{" "}
					<Link href={DATA_RETENTION_HREF} className="text-blue-600 hover:underline dark:text-blue-400">
						{m.FINDING_CREDENTIAL_NOT_KEPT_LINK}
					</Link>
				</p>
			) : null}
			{status.state === "stored" ? (
				<>
					<p className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
						<KeyRound className="h-3.5 w-3.5" />
						{m.FINDING_CREDENTIAL_STORED(status.token)}
					</p>
					{value !== null ? (
						<>
							<div className="flex items-center justify-between gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-800 dark:bg-amber-950">
								<code className="break-all font-mono text-sm text-stone-900 select-all dark:text-stone-100" data-testid="revealed-finding-credential">
									{value}
								</code>
								<Button size="sm" variant="ghost" onClick={() => setValue(null)} aria-label={m.CAPTURED_CREDENTIAL_HIDE}>
									<EyeOff className="h-4 w-4" />
								</Button>
							</div>
							<p className={TEXT}>{m.SENSITIVE_REVEAL_SHOWN(REVEAL_SECONDS)}</p>
						</>
					) : null}
					{value === null && !asking ? (
						<Button size="sm" variant="outline" onClick={() => setAsking(true)}>
							<Eye className="mr-1.5 h-4 w-4" />
							{m.FINDING_CREDENTIAL_VIEW}
						</Button>
					) : null}
					{asking ? (
						<div className="space-y-2">
							<label htmlFor="credential-reason" className="text-xs font-medium text-stone-700 dark:text-stone-300">
								{m.CAPTURED_CREDENTIAL_REASON_LABEL}
							</label>
							<textarea
								id="credential-reason"
								className="w-full rounded-sm border border-stone-300 bg-white p-2 text-sm dark:border-stone-700 dark:bg-stone-900"
								rows={2}
								maxLength={500}
								autoComplete="off"
								placeholder={m.CAPTURED_CREDENTIAL_REASON_PLACEHOLDER}
								value={reason}
								onChange={(e) => setReason(e.target.value)}
							/>
							<p className={TEXT}>{m.SENSITIVE_REVEAL_AUDITED}</p>
							<div className="flex justify-end gap-2">
								<Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
									{m.SENSITIVE_REVEAL_CANCEL}
								</Button>
								<Button size="sm" disabled={busy || reason.trim().length < MIN_REASON} onClick={() => void reveal()}>
									{busy ? m.CAPTURED_CREDENTIAL_REVEALING : m.FINDING_CREDENTIAL_VIEW}
								</Button>
							</div>
						</div>
					) : null}
				</>
			) : null}
			{error ? (
				<p role="alert" className="text-xs text-red-600 dark:text-red-400">
					{error}
				</p>
			) : null}
		</div>
	);
}
