"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { passportFromInput, peekPassport } from "@/lib/platform/agent-authorization/passports/peek";

type Verdict = { valid: true; assurance?: string; reason?: string } | { valid: false; reason: string };

const DOCS_URL = "https://docs.shield360.ai/latest/shield360/agent-passports#for-receivers-verify-a-passport";

export default function VerifyAgent() {
	const m = getMessage();
	const [passport, setPassport] = useState("");
	const [audience, setAudience] = useState("");
	const [state, setState] = useState<"idle" | "checking" | "done" | "failed">("idle");
	const [error, setError] = useState("");
	const [verdict, setVerdict] = useState<Verdict | null>(null);

	const peek = useMemo(() => peekPassport(passport), [passport]);
	const notPassport = passport.trim().length > 0 && !peek;

	const reset = () => {
		setVerdict(null);
		setState("idle");
		setError("");
	};

	const check = async () => {
		setState("checking");
		setError("");
		setVerdict(null);
		try {
			const response = await fetch("/api/agent-passports/verify", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ passport: passportFromInput(passport), audience: audience.trim() }),
			});
			const body = (await response.json().catch(() => null)) as (Verdict & { err?: string }) | null;
			if (!response.ok || !body || typeof body.valid !== "boolean") {
				setError(body?.err || m.AGENT_VERIFY_FAILED);
				setState("failed");
				return;
			}
			setVerdict(body);
			setState("done");
		} catch {
			setError(m.AGENT_VERIFY_FAILED);
			setState("failed");
		}
	};

	const when = (d: Date | null) => (d ? d.toLocaleString() : m.AGENT_VERIFY_CLAIM_NONE);
	const assuranceLabel = (a: string) => m.INBOUND_AGENTS_ASSURANCE_LABELS[a] || a;
	const expired = peek?.expiresAt ? peek.expiresAt.getTime() < Date.now() : false;

	return (
		<main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col gap-4 px-4 py-10">
			<h1 className="text-2xl font-semibold">{m.AGENT_VERIFY_TITLE}</h1>
			<p className="text-sm text-stone-600 dark:text-stone-400">{m.AGENT_VERIFY_DESCRIPTION}</p>

			<div className="flex flex-col gap-2">
				<Label htmlFor="agent-passport">{m.AGENT_VERIFY_PASSPORT}</Label>
				<Textarea
					id="agent-passport"
					value={passport}
					onChange={(e) => {
						setPassport(e.target.value);
						reset();
					}}
					rows={6}
					className="break-all font-mono text-xs"
					placeholder={m.AGENT_VERIFY_PASSPORT_PLACEHOLDER}
					spellCheck={false}
					autoComplete="off"
				/>
				{notPassport ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-300">
						{m.AGENT_VERIFY_NOT_A_PASSPORT}
					</p>
				) : null}
			</div>

			<div className="flex flex-col gap-2">
				<Label htmlFor="agent-audience">{m.AGENT_VERIFY_AUDIENCE}</Label>
				<Input
					id="agent-audience"
					value={audience}
					onChange={(e) => {
						setAudience(e.target.value);
						reset();
					}}
					placeholder={m.AGENT_VERIFY_AUDIENCE_PLACEHOLDER}
					spellCheck={false}
					autoComplete="off"
				/>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_VERIFY_AUDIENCE_HELP}</p>
				{peek?.aud && peek.aud !== audience.trim() ? (
					<div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => {
								setAudience(peek.aud || "");
								reset();
							}}
						>
							{m.AGENT_VERIFY_USE_CLAIMED_AUDIENCE(peek.aud)}
						</Button>
					</div>
				) : null}
			</div>

			<div>
				<Button onClick={check} disabled={!peek || !audience.trim() || state === "checking"}>
					{state === "checking" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
					{state === "checking" ? m.AGENT_VERIFY_CHECKING : m.AGENT_VERIFY_CHECK}
				</Button>
			</div>

			{state === "failed" ? (
				<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
					{error}
				</p>
			) : null}

			{verdict ? (
				<section
					role="status"
					className={`flex flex-col gap-2 rounded-lg border p-4 text-sm ${
						verdict.valid
							? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200"
							: "border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200"
					}`}
				>
					<p className="flex items-center gap-2 font-semibold">
						{verdict.valid ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <XCircle className="h-4 w-4" aria-hidden="true" />}
						{verdict.valid ? m.AGENT_VERIFY_VALID : m.AGENT_VERIFY_INVALID}
					</p>
					{verdict.valid ? (
						<>
							<p>{m.AGENT_VERIFY_VALID_DETAIL}</p>
							{verdict.assurance ? <p>{m.AGENT_VERIFY_PERSON(assuranceLabel(verdict.assurance))}</p> : null}
							{verdict.reason ? <p>{m.AGENT_VERIFY_DOWNGRADES[verdict.reason] || verdict.reason}</p> : null}
						</>
					) : (
						<p>{m.AGENT_VERIFY_REASONS[verdict.reason] || m.AGENT_VERIFY_REASON_UNKNOWN(verdict.reason)}</p>
					)}
				</section>
			) : null}

			{peek ? (
				<section className="flex flex-col gap-2 rounded-lg border border-stone-200 p-4 text-sm dark:border-stone-800">
					<h2 className="font-semibold">{m.AGENT_VERIFY_CLAIMS_TITLE}</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AGENT_VERIFY_CLAIMS_UNCHECKED}</p>
					<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
						<dt>{m.AGENT_VERIFY_CLAIM_AGENT}</dt>
						<dd className="break-all">
							{peek.agentName || m.AGENT_VERIFY_CLAIM_NONE}
							{peek.agentStatus ? ` (${peek.agentStatus === "enrolled" ? m.AGENT_VERIFY_CLAIM_ENROLLED : m.AGENT_VERIFY_CLAIM_NOT_ENROLLED})` : ""}
						</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_OPERATOR}</dt>
						<dd className="break-all">
							{[peek.operatorName, peek.operatorDomain].filter(Boolean).join(" · ") || m.AGENT_VERIFY_CLAIM_NONE}
						</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_AUDIENCE}</dt>
						<dd className="break-all font-mono">{peek.aud || m.AGENT_VERIFY_CLAIM_NONE}</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_ISSUER}</dt>
						<dd className="break-all font-mono">{peek.iss || m.AGENT_VERIFY_CLAIM_NONE}</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_ISSUED}</dt>
						<dd>{when(peek.issuedAt)}</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_EXPIRES}</dt>
						<dd>
							{when(peek.expiresAt)}
							{expired ? ` (${m.AGENT_VERIFY_EXPIRED_AGO})` : ""}
						</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_PERSON}</dt>
						<dd>{peek.assurance ? assuranceLabel(peek.assurance) : m.AGENT_VERIFY_CLAIM_NONE}</dd>
						<dt>{m.AGENT_VERIFY_CLAIM_SCOPES}</dt>
						<dd className="break-all font-mono">{peek.scopes.length ? peek.scopes.join(" ") : m.AGENT_VERIFY_CLAIM_NONE}</dd>
					</dl>
				</section>
			) : null}

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.AGENT_VERIFY_FOR_DEVELOPERS}{" "}
				<a href={DOCS_URL} className="underline" target="_blank" rel="noreferrer">
					{m.AGENT_VERIFY_DOCS_LINK}
				</a>
			</p>
		</main>
	);
}
