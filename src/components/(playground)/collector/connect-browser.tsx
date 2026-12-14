"use client";

/**
 * SHIELD: connection codes for the browser extension installed by hand (from
 * the Chrome Web Store), where no device management hands it the install key.
 * An administrator creates a code here and the person enters it in the
 * extension; see lib/platform/collector/connect-code.ts. The code is shown
 * once, in the create response.
 */

import { useEffect, useState } from "react";
import { Copy, Link2, Loader2, Plus } from "lucide-react";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TOAST_ID = "collector-connect-code";
const MUTED = "text-xs text-stone-500 dark:text-stone-400";

type Created = { code: string; expiresAt: string };

/** SHIELD: the copy, for the VS Code extension, which connects with the same codes. */
export type ConnectCopy = { title: string; hint: string; expires: (time: string) => string; note: string };

export default function ConnectBrowser({ server, copy: text }: { server: string; copy?: ConnectCopy }) {
	const m = getMessage();
	const words: ConnectCopy = text ?? {
		title: m.COLLECTOR_SETUP_CONNECT_TITLE,
		hint: m.COLLECTOR_SETUP_CONNECT_HINT,
		expires: m.COLLECTOR_SETUP_CONNECT_EXPIRES,
		note: m.COLLECTOR_SETUP_CONNECT_UNMANAGED_NOTE,
	};
	const [created, setCreated] = useState<Created | null>(null);
	const [now, setNow] = useState(() => Date.now());
	const { fireRequest, isLoading } = useFetchWrapper<Created>();

	// Re-render when the shown code expires, so a dead code is not copied.
	useEffect(() => {
		if (!created) return;
		const left = new Date(created.expiresAt).getTime() - Date.now();
		if (left <= 0) return;
		const id = window.setTimeout(() => setNow(Date.now()), left + 250);
		return () => window.clearTimeout(id);
	}, [created]);

	const expired = created ? new Date(created.expiresAt).getTime() <= now : false;

	const create = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		fireRequest({
			requestType: "POST",
			url: "/api/collector/connect-codes",
			body: JSON.stringify({}),
			successCb: (data?: Created) => {
				if (data?.code && data.expiresAt) {
					setCreated(data);
					setNow(Date.now());
				}
				toast.success(m.COLLECTOR_SETUP_CONNECT_CREATED, { id: TOAST_ID });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	return (
		<Card>
			<CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
				<div className="space-y-1">
					<CardTitle className="flex items-center gap-2 text-sm font-medium">
						<Link2 className="size-4" />
						{words.title}
					</CardTitle>
					<p className={MUTED}>{words.hint}</p>
				</div>
				<Button size="sm" variant={created ? "ghost" : "default"} onClick={create} disabled={isLoading}>
					{isLoading ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Plus className="mr-1.5 size-3.5" />}
					{created ? m.COLLECTOR_SETUP_CONNECT_ANOTHER : m.COLLECTOR_SETUP_CONNECT_CREATE}
				</Button>
			</CardHeader>
			<CardContent className="space-y-3">
				{created &&
					(expired ? (
						<p className="text-xs text-amber-700 dark:text-amber-300">{m.COLLECTOR_SETUP_CONNECT_EXPIRED}</p>
					) : (
						<div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
							<div className="flex items-center gap-2">
								<code className="flex-1 font-mono text-lg tracking-widest text-stone-900 dark:text-stone-100">
									{created.code}
								</code>
								<Button
									size="sm"
									variant="ghost"
									aria-label={m.COPY_SNIPPET}
									onClick={() => {
										copy(created.code);
										toast.success(m.COPIED_TO_CLIPBOARD, { id: TOAST_ID });
									}}
								>
									<Copy className="size-3.5" />
								</Button>
							</div>
							<p className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">
								{words.expires(new Date(created.expiresAt).toLocaleTimeString())}
							</p>
							<p className={`mt-1 ${MUTED}`}>{m.COLLECTOR_SETUP_CONNECT_SERVER(server)}</p>
						</div>
					))}
				<p className={MUTED}>{words.note}</p>
			</CardContent>
		</Card>
	);
}
