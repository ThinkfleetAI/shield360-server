"use client";

// SHIELD: security rules engine — the save's confirmation when the rules need
// a RASP setting changed (overrides.ts): exactly which app's setting goes
// from what to what, and which rules start blocking. Saving goes ahead only
// from here, with the digest the server sent; cancel changes nothing.

import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { AppSettingChange } from "@/lib/security/rules/overrides";

export default function SettingChangesDialog({ changes, saving, onConfirm, onCancel }: { changes: AppSettingChange[]; saving: boolean; onConfirm: () => void; onCancel: () => void }) {
	const m = getMessage();
	const mode = (v: string) => (m.SR_WAF_MODE_LABELS[v] ?? v).toLowerCase();
	return (
		<ModalOverlay isOpen isDismissable onOpenChange={(open) => (open ? undefined : onCancel())} className="fixed inset-0 z-50 flex min-h-dvh items-center justify-center bg-overlay/70 p-4">
			<Modal className="w-full max-w-lg rounded-xl bg-bg-primary shadow-xl ring-1 ring-border-secondary">
				<Dialog role="alertdialog" className="flex max-h-[80dvh] flex-col gap-4 overflow-y-auto p-5 outline-hidden">
					<Heading slot="title" className="text-md font-semibold text-text-primary">
						{m.SR_CONFIRM_TITLE}
					</Heading>
					<p className="text-sm text-tertiary">{m.SR_CONFIRM_INTRO}</p>
					<ul className="flex flex-col gap-3">
						{changes.map((c) => (
							<li key={`${c.app}:${c.attack}`} className="flex flex-col gap-1 rounded-lg bg-bg-secondary p-3 text-sm">
								<span className="font-medium text-text-primary">
									{c.attack === "custom_rule" ? m.SR_CONFIRM_CUSTOM_CHANGE(c.app, mode(c.from), mode(c.to)) : m.SR_CONFIRM_CHANGE(c.app, m.SR_RASP_CHECK_LABELS[c.attack] ?? c.attack, mode(c.from), mode(c.to))}
								</span>
								{c.startsBlocking.length ? (
									<>
										<span className="text-text-secondary">{m.SR_CONFIRM_STARTS_BLOCKING(c.startsBlocking.length)}</span>
										<ul className="list-disc pl-5 text-text-secondary">
											{c.startsBlocking.map((r) => (
												<li key={r.id}>{r.name}</li>
											))}
										</ul>
									</>
								) : null}
							</li>
						))}
					</ul>
					<p className="text-xs text-tertiary">{m.SR_CONFIRM_RECORDED}</p>
					<div className="flex justify-end gap-2">
						<Button size="sm" color="secondary" onPress={onCancel} autoFocus>
							{m.SR_CANCEL}
						</Button>
						<Button size="sm" color="primary" isLoading={saving} onPress={onConfirm}>
							{m.SR_CONFIRM_SAVE}
						</Button>
					</div>
				</Dialog>
			</Modal>
		</ModalOverlay>
	);
}
