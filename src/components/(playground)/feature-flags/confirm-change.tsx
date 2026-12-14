"use client";

/**
 * SHIELD: feature flags — the confirmation a toggle, archive or revert asks
 * for, with the change comment when the organisation wants one.
 */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import getMessage from "@/constants/messages";
import type { CommentMode } from "@/lib/platform/change-control/types";

export type PendingConfirm = {
	title: string;
	description: string;
	confirmLabel: string;
	destructive?: boolean;
	run: (comment: string) => Promise<void>;
};

export default function ConfirmChange({ pending, commentMode, onClose }: { pending: PendingConfirm | null; commentMode: CommentMode; onClose: () => void }) {
	const m = getMessage();
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		setComment("");
		setBusy(false);
	}, [pending]);

	const confirm = async () => {
		if (!pending || commentMissing(commentMode, comment)) return;
		setBusy(true);
		try {
			await pending.run(comment.trim());
			onClose();
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={!!pending} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{pending?.title}</DialogTitle>
					<DialogDescription>{pending?.description}</DialogDescription>
				</DialogHeader>
				<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={busy} />
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{m.FLAGS_CANCEL}
					</Button>
					<Button type="button" variant={pending?.destructive ? "destructive" : "default"} disabled={busy || commentMissing(commentMode, comment)} onClick={confirm}>
						{pending?.confirmLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
