"use client";

// SHIELD: identity-aware access — Edge instances that cannot enforce a
// sign-in rule (sign-in-coverage.ts): the save's acknowledgement, naming each
// instance and what to do, and the page's persistent warning, recomputed from
// heartbeats on every read. Saving goes ahead only from the dialog, with the
// digest the server sent.

import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { gapInstances, type GapInstance, type SignInGap } from "@/lib/security/rules/sign-in-coverage";

function InstanceList({ instances }: { instances: GapInstance[] }) {
	const m = getMessage();
	return (
		<ul className="list-disc pl-5 text-sm text-text-secondary">
			{instances.map((i) => (
				<li key={i.id}>{m.SR_SIGN_IN_GAPS_INSTANCE(i.name, i.version, m.SR_SIGN_IN_GAPS_REASONS[i.reason] ?? i.reason)}</li>
			))}
		</ul>
	);
}

export function SignInGapsBanner({ gaps }: { gaps: SignInGap[] }) {
	const m = getMessage();
	const instances = gapInstances(gaps);
	return (
		<div role="alert" className="flex flex-col gap-2 rounded-lg bg-error-secondary px-3 py-2 text-sm text-error-primary">
			<p className="font-semibold">{m.SR_SIGN_IN_GAPS_BANNER(gaps.length, instances.length)}</p>
			<ul className="list-disc pl-5">
				{gaps.map((g) => (
					<li key={g.ruleId}>{m.SR_SIGN_IN_GAPS_RULE(g.ruleName, g.instances.map((i) => i.name).join(", "))}</li>
				))}
			</ul>
			<InstanceList instances={instances} />
		</div>
	);
}

export default function SignInGapsDialog({ instances, saving, onConfirm, onCancel }: { instances: GapInstance[]; saving: boolean; onConfirm: () => void; onCancel: () => void }) {
	const m = getMessage();
	return (
		<ModalOverlay isOpen isDismissable onOpenChange={(open) => (open ? undefined : onCancel())} className="fixed inset-0 z-50 flex min-h-dvh items-center justify-center bg-overlay/70 p-4">
			<Modal className="w-full max-w-lg rounded-xl bg-bg-primary shadow-xl ring-1 ring-border-secondary">
				<Dialog role="alertdialog" className="flex max-h-[80dvh] flex-col gap-4 overflow-y-auto p-5 outline-hidden">
					<Heading slot="title" className="text-md font-semibold text-text-primary">
						{m.SR_SIGN_IN_GAPS_TITLE}
					</Heading>
					<p className="text-sm text-tertiary">{m.SR_SIGN_IN_GAPS_INTRO}</p>
					<InstanceList instances={instances} />
					<p className="text-xs text-tertiary">{m.SR_SIGN_IN_GAPS_RECORDED}</p>
					<div className="flex justify-end gap-2">
						<Button size="sm" color="secondary" onPress={onCancel}>
							{m.SR_CANCEL}
						</Button>
						<Button size="sm" color="primary-destructive" isLoading={saving} onPress={onConfirm}>
							{m.SR_SIGN_IN_GAPS_CONFIRM}
						</Button>
					</div>
				</Dialog>
			</Modal>
		</ModalOverlay>
	);
}
