"use client";

// SHIELD: query dashboards — a small confirmation (discard changes, delete),
// on React Aria's modal like the rest of the Untitled UI set: focus is trapped
// and Escape cancels.

import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button } from "@/components/base/buttons/button";

export default function ConfirmDialog({
	title,
	body,
	confirmLabel,
	cancelLabel,
	destructive,
	onConfirm,
	onCancel,
}: {
	title: string;
	body: string;
	confirmLabel: string;
	cancelLabel: string;
	destructive?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	return (
		<ModalOverlay isOpen isDismissable onOpenChange={(open) => (open ? undefined : onCancel())} className="fixed inset-0 z-50 flex min-h-dvh items-center justify-center bg-overlay/70 p-4">
			<Modal className="w-full max-w-md rounded-xl bg-bg-primary shadow-xl ring-1 ring-border-secondary">
				<Dialog role="alertdialog" className="flex flex-col gap-4 p-5 outline-hidden">
					<Heading slot="title" className="text-md font-semibold text-text-primary">
						{title}
					</Heading>
					<p className="text-sm text-tertiary">{body}</p>
					<div className="flex justify-end gap-2">
						<Button size="sm" color="secondary" onPress={onCancel} autoFocus>
							{cancelLabel}
						</Button>
						<Button size="sm" color={destructive ? "primary-destructive" : "primary"} onPress={onConfirm}>
							{confirmLabel}
						</Button>
					</div>
				</Dialog>
			</Modal>
		</ModalOverlay>
	);
}
