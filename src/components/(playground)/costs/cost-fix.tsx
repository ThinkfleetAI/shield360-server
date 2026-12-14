"use client";

/**
 * SHIELD: Costs → Cost of code — how to fix one costly code pattern: why it
 * costs, what to do, a before-and-after example in the finding's language,
 * and the finding as a ticket to copy or send to an alert channel
 * (lib/platform/cost-of-code/fixes.ts). The server checks costs.manage on
 * send; the form only hides what would be refused.
 */

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { fixFor, ticketOf } from "@/lib/platform/cost-of-code/fixes";
import type { CostPattern } from "@/lib/platform/cost-of-code/patterns";
import { getRequestHeaders } from "@/utils/api";

export type FixChannels = { channels: { id: string; name: string; type: string }[]; canSend: boolean };

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const CODE = "overflow-x-auto rounded-md border border-stone-200 bg-stone-50 p-2 font-mono text-[11px] leading-5 text-stone-800 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200";

export default function CostFix({ finding, channels }: { finding: CostPattern; channels: FixChannels | null }) {
	const m = getMessage();
	const fix = fixFor(finding);
	const [channelId, setChannelId] = useState("");
	const [busy, setBusy] = useState(false);

	const copy = async () => {
		const ticket = ticketOf(finding, typeof window === "undefined" ? null : `${window.location.origin}/costs?tab=code`);
		try {
			await navigator.clipboard.writeText(`${ticket.title}\n\n${ticket.body}`);
			toast.success(m.COST_FIX_COPIED);
		} catch {
			toast.error(m.COST_FIX_COPY_FAILED);
		}
	};

	const send = async () => {
		if (!channelId) return;
		setBusy(true);
		try {
			const response = await fetch("/api/costs/code/patterns/send", {
				method: "POST",
				cache: "no-store",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ fingerprint: finding.fingerprint, channelId }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { channel: string }; err?: string };
			if (response.ok && body.data) toast.success(m.COST_FIX_SENT(body.data.channel));
			else toast.error(body.err || m.COST_FIX_SEND_FAILED);
		} catch {
			toast.error(m.COST_FIX_SEND_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex max-w-4xl flex-col gap-2 text-xs text-stone-700 dark:text-stone-300">
			{fix ? (
				<>
					<p>
						<span className="font-medium text-stone-900 dark:text-stone-100">{m.COST_FIX_WHY}: </span>
						{fix.why}
					</p>
					<p>
						<span className="font-medium text-stone-900 dark:text-stone-100">{m.COST_FIX_HOW}: </span>
						{fix.how}
					</p>
					{fix.before && fix.after ? (
						<div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
							<div>
								<p className="mb-1 font-medium text-stone-500 dark:text-stone-400">{m.COST_FIX_BEFORE}</p>
								<pre className={CODE}>{fix.before}</pre>
							</div>
							<div>
								<p className="mb-1 font-medium text-stone-500 dark:text-stone-400">{m.COST_FIX_AFTER}</p>
								<pre className={CODE}>{fix.after}</pre>
							</div>
						</div>
					) : null}
				</>
			) : null}
			<div className="flex flex-wrap items-center gap-2">
				<Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
					{m.COST_FIX_COPY}
				</Button>
				{channels?.canSend ? (
					channels.channels.length ? (
						<>
							<span className="text-stone-500 dark:text-stone-400">{m.COST_FIX_SEND}</span>
							<select className={SELECT} value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label={m.COST_FIX_SEND}>
								<option value="">{m.COST_FIX_SEND_CHOOSE}</option>
								{channels.channels.map((c) => (
									<option key={c.id} value={c.id}>
										{c.name} ({c.type})
									</option>
								))}
							</select>
							<Button type="button" size="sm" disabled={!channelId || busy} onClick={() => void send()}>
								{m.COST_FIX_SEND_BUTTON}
							</Button>
						</>
					) : (
						<span className="text-stone-500 dark:text-stone-400">{m.COST_FIX_NO_CHANNELS}</span>
					)
				) : null}
			</div>
		</div>
	);
}
