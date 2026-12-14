"use client";

/**
 * SHIELD: feature flags — a flag's versions, newest first: what kind of
 * change, who made it and who approved it, the comment, and a revert to any
 * earlier version (a change of its own, under change control).
 */

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { FlagDetail, FlagView } from "@/lib/platform/flags/types";
import { flagUrl, useFlagData, when } from "./api";

export default function FlagHistory({
	flag,
	onClose,
	onRevert,
}: {
	flag: FlagView;
	onClose: () => void;
	onRevert: (version: number) => void;
}) {
	const m = getMessage();
	const [load, reload] = useFlagData<FlagDetail>(flagUrl(flag.id));

	const body = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		const { versions, canManage } = load.data;
		if (!versions.length) return <Empty>{m.FLAGS_HISTORY_EMPTY}</Empty>;
		const latest = versions[0].version;
		return (
			<ol className="space-y-2">
				{versions.map((v) => (
					<li key={v.version} className="rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="font-medium text-stone-900 dark:text-stone-100">
								{m.FLAGS_HISTORY_VERSION(v.version)} · {m.FLAGS_CHANGE_LABELS[v.change] || v.change}
							</span>
							{canManage && v.version !== latest && !load.data.flag.archived ? (
								<Button size="sm" variant="outline" onClick={() => onRevert(v.version)}>
									{m.FLAGS_REVERT}
								</Button>
							) : null}
						</div>
						<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
							{m.FLAGS_HISTORY_BY(v.changedBy || m.CHANGE_SOMEONE, when(v.createdAt))}
							{v.approvedBy ? ` · ${m.FLAGS_HISTORY_APPROVED_BY(v.approvedBy)}` : ""}
						</p>
						{v.comment ? <p className="mt-1 text-xs text-stone-700 dark:text-stone-300">{v.comment}</p> : null}
					</li>
				))}
			</ol>
		);
	};

	return (
		<Dialog open onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{m.FLAGS_HISTORY_TITLE(flag.key)}</DialogTitle>
					<DialogDescription>{m.FLAGS_HISTORY_HELP}</DialogDescription>
				</DialogHeader>
				{body()}
			</DialogContent>
		</Dialog>
	);
}
