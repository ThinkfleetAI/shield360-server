"use client";

/**
 * SHIELD: content capture — what Shield360 Edge captured of one request or
 * its response, on the security event page: the headers and a formatted
 * body. Credentials appear as their tokens ([token:fp_1a2b3c4d]); "Reveal"
 * asks for a reason and shows the value once, from the credential store. The
 * value lives only in this component's state while its dialog is open: it is
 * never cached, stored in the browser or put in the URL, and closing the
 * dialog clears it. The route decides whether the caller may reveal.
 */

import { Fragment, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import type { CapturedContents, CapturedCredentialRef, CapturedSideView } from "@/lib/security/event-replay/shared";
import { getRequestHeaders } from "@/utils/api";

const TOKEN = /\[[a-z0-9_]{1,40}(?::fp_[0-9a-f]{8})?\]/g;
const MONO = "font-mono text-xs text-stone-800 dark:text-stone-200";
const HELP = "text-xs text-stone-500 dark:text-stone-400";
const BOX = "max-h-80 overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm bg-stone-100 px-2 py-1 dark:bg-stone-900";

/** A JSON body indented; anything else as it is. */
export function formatBody(body: string, contentType: string): string {
	const trimmed = body.trim();
	if (!/json/i.test(contentType) && !/^[[{]/.test(trimmed)) return body;
	try {
		return JSON.stringify(JSON.parse(trimmed), null, 2);
	} catch {
		return body;
	}
}

function RevealCredential({ credential }: { credential: CapturedCredentialRef }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [value, setValue] = useState<string | null>(null);

	const close = () => {
		// The value goes with the dialog.
		setOpen(false);
		setValue(null);
		setReason("");
		setError(null);
	};

	const reveal = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch("/api/app-security/captured-credentials/reveal", {
				method: "POST",
				cache: "no-store",
				headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
				body: JSON.stringify({ ref: credential.ref, reason }),
			});
			const json = await res.json().catch(() => ({}));
			if (!res.ok || typeof json?.data?.value !== "string") throw new Error(typeof json?.err === "string" ? json.err : m.CAPTURED_CREDENTIAL_REVEAL_FAILED);
			setValue(json.data.value);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.CAPTURED_CREDENTIAL_REVEAL_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<span className="inline-flex items-baseline gap-1">
				<span className="rounded-sm bg-amber-100 px-1 text-amber-900 dark:bg-amber-950 dark:text-amber-200">{credential.token}</span>
				<button type="button" className="text-[11px] text-sky-700 hover:underline dark:text-sky-400" onClick={() => setOpen(true)}>
					{m.CAPTURED_CREDENTIAL_REVEAL}
				</button>
			</span>
			{open ? (
				<Dialog open onOpenChange={(next) => !next && close()}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>{m.CAPTURED_CREDENTIAL_REVEAL_TITLE(credential.token)}</DialogTitle>
							<DialogDescription>{m.CAPTURED_CREDENTIAL_REVEAL_BODY}</DialogDescription>
						</DialogHeader>
						{value === null ? (
							<label className="flex flex-col gap-1 text-sm text-stone-700 dark:text-stone-300">
								{m.CAPTURED_CREDENTIAL_REASON_LABEL}
								<textarea
									className="min-h-16 rounded-sm border border-stone-200 bg-white p-2 text-sm dark:border-stone-700 dark:bg-stone-900"
									value={reason}
									maxLength={500}
									placeholder={m.CAPTURED_CREDENTIAL_REASON_PLACEHOLDER}
									onChange={(e) => setReason(e.target.value)}
									autoComplete="off"
								/>
							</label>
						) : (
							<div className="flex flex-col gap-1">
								<code className={`${BOX} ${MONO} select-all`} data-testid="revealed-credential">
									{value}
								</code>
								<p className={HELP}>{m.CAPTURED_CREDENTIAL_VALUE_NOTE}</p>
							</div>
						)}
						{error ? (
							<p role="alert" className="text-xs text-rose-700 dark:text-rose-400">
								{error}
							</p>
						) : null}
						<DialogFooter className="gap-2">
							{value === null ? (
								<Button disabled={busy || reason.trim().length < 5} onClick={() => void reveal()}>
									{busy ? m.CAPTURED_CREDENTIAL_REVEALING : m.CAPTURED_CREDENTIAL_REVEAL_SUBMIT}
								</Button>
							) : (
								<Button variant="outline" onClick={close}>
									{m.CAPTURED_CREDENTIAL_HIDE}
								</Button>
							)}
						</DialogFooter>
					</DialogContent>
				</Dialog>
			) : null}
		</>
	);
}

/** Text with each credential token that has a store reference made revealable. */
export function TokenText({ text, credentials }: { text: string; credentials: CapturedCredentialRef[] }) {
	const byToken = new Map(credentials.map((c) => [c.token, c]));
	const parts: React.ReactNode[] = [];
	let pos = 0;
	for (const match of Array.from(text.matchAll(TOKEN))) {
		const at = match.index ?? 0;
		const credential = byToken.get(match[0]);
		if (!credential) continue;
		parts.push(<Fragment key={`t-${pos}`}>{text.slice(pos, at)}</Fragment>);
		parts.push(<RevealCredential key={`c-${at}`} credential={credential} />);
		pos = at + match[0].length;
	}
	parts.push(<Fragment key="end">{text.slice(pos)}</Fragment>);
	return <>{parts}</>;
}

function Side({ side, credentials }: { side: CapturedSideView; credentials: CapturedCredentialRef[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2">
			<div>
				<p className="text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.CAPTURED_CONTENTS_HEADERS}</p>
				{side.headers.length ? (
					<dl className={`${BOX} grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-3`}>
						{side.headers.map(([name, value], i) => (
							<Fragment key={`${name}-${i}`}>
								<dt className={`${MONO} text-stone-500 dark:text-stone-400`}>{name}</dt>
								<dd className={MONO}>
									<TokenText text={value} credentials={credentials} />
								</dd>
							</Fragment>
						))}
					</dl>
				) : (
					<p className={HELP}>{m.CAPTURED_CONTENTS_NO_HEADERS}</p>
				)}
			</div>
			<div>
				<p className="text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.CAPTURED_CONTENTS_BODY}</p>
				{side.contentType || side.size ? <p className={HELP}>{m.CAPTURED_CONTENTS_SIZE(side.contentType, side.size)}</p> : null}
				{side.omitted ? (
					<p className={HELP}>{m.CAPTURED_CONTENTS_OMITTED[side.omitted] ?? side.omitted}</p>
				) : side.body ? (
					<pre className={`${BOX} ${MONO}`}>
						<TokenText text={formatBody(side.body, side.contentType)} credentials={credentials} />
					</pre>
				) : (
					<p className={HELP}>{m.CAPTURED_CONTENTS_NO_BODY}</p>
				)}
				{side.truncated ? <p className={HELP}>{m.CAPTURED_CONTENTS_TRUNCATED(side.size)}</p> : null}
			</div>
		</div>
	);
}

/** One side of a captured request, under its step in the replay. */
export default function CapturedContentsView({ contents, side }: { contents: CapturedContents; side: "request" | "response" }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-2 rounded-sm border border-stone-200 p-3 dark:border-stone-800" data-testid={`captured-${side}`}>
			<p className="text-xs font-semibold text-stone-800 dark:text-stone-200">
				{side === "request" ? m.CAPTURED_CONTENTS_REQUEST : m.CAPTURED_CONTENTS_RESPONSE}
				{side === "request" ? (
					<span className={`ml-2 ${MONO}`}>
						{contents.method} <TokenText text={contents.path} credentials={contents.credentials} />
					</span>
				) : contents.status ? (
					<span className="ml-2 font-normal text-stone-500 dark:text-stone-400">{m.CAPTURED_CONTENTS_STATUS(contents.status)}</span>
				) : null}
			</p>
			<Side side={contents[side]} credentials={contents.credentials} />
			{contents.credentials.length ? <p className={HELP}>{m.CAPTURED_CONTENTS_CREDENTIALS_NOTE}</p> : null}
		</div>
	);
}
