"use client";

/**
 * SHIELD: NAIC AI system register — "Add AI system" on the AI inventory:
 * registers an AI system or model that telemetry does not discover (a
 * pricing GLM, a claims triage model, a vendor's scoring model). The rest of
 * its NAIC profile is filled in on its own page, where this opens on success.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { useCrossModuleLock } from "@/components/module-teaser";
import getMessage from "@/constants/messages";
import { registeredKey } from "@/lib/platform/governance/ai-systems/input";
import { MODEL_TYPES, OPERATION_AREAS, PRODUCTION_STATUSES, SYSTEM_KINDS, type SystemKind } from "@/lib/platform/governance/ai-systems/types";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TOAST_ID = "ai-system-register";

export default function AiSystemRegisterButton({ onRegistered }: { onRegistered?: () => void }) {
	const m = getMessage();
	const router = useRouter();
	const locked = useCrossModuleLock("/api/governance/ai-systems", "POST");
	const [open, setOpen] = useState(false);
	const [kind, setKind] = useState<SystemKind>("system");
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [status, setStatus] = useState("production");
	const [areas, setAreas] = useState<string[]>([]);
	const [types, setTypes] = useState<string[]>([]);
	const { fireRequest, isLoading } = useFetchWrapper<{ key: string }>();

	// Registering is part of Compliance; without it the button is not offered.
	if (locked) return null;

	const key = name.trim() ? registeredKey(kind, name) : null;
	const toggle = (list: string[], value: string, on: boolean) => (on ? [...list, value] : list.filter((v) => v !== value));

	const submit = () => {
		toast.loading(m.AI_SYSTEM_ADDING, { id: TOAST_ID });
		fireRequest({
			requestType: "POST",
			url: "/api/governance/ai-systems",
			responseDataKey: "data",
			body: JSON.stringify({ kind, name, description, productionStatus: status, operationAreas: areas, modelTypes: types }),
			successCb: (res?: { key: string }) => {
				toast.success(m.AI_SYSTEM_ADDED, { id: TOAST_ID });
				setOpen(false);
				onRegistered?.();
				if (res?.key) router.push(assetHref(res.key));
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	return (
		<>
			<DemoReadOnly>
				<Button size="sm" onClick={() => setOpen(true)}>
					<Plus className="mr-1.5 h-3.5 w-3.5" />
					{m.AI_SYSTEM_ADD}
				</Button>
			</DemoReadOnly>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
					<DialogHeader>
						<DialogTitle>{m.AI_SYSTEM_ADD_TITLE}</DialogTitle>
						<DialogDescription>{m.AI_SYSTEM_ADD_DESCRIPTION}</DialogDescription>
					</DialogHeader>
					<div className="grid gap-4 md:grid-cols-2">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="register-kind">{m.AI_SYSTEM_FIELD_KIND}</Label>
							<Select value={kind} onValueChange={(v) => setKind(v as SystemKind)}>
								<SelectTrigger id="register-kind" aria-label={m.AI_SYSTEM_FIELD_KIND}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{SYSTEM_KINDS.map((k) => (
										<SelectItem key={k} value={k}>
											{m.NAIC_KIND_LABELS[k]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.NAIC_KIND_HINTS[kind]}</p>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="register-status">{m.AI_SYSTEM_FIELD_STATUS}</Label>
							<Select value={status} onValueChange={setStatus}>
								<SelectTrigger id="register-status" aria-label={m.AI_SYSTEM_FIELD_STATUS}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{PRODUCTION_STATUSES.map((s) => (
										<SelectItem key={s} value={s}>
											{m.NAIC_PRODUCTION_STATUS_LABELS[s]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1.5 md:col-span-2">
							<Label htmlFor="register-name">{m.AI_SYSTEM_FIELD_NAME}</Label>
							<Input id="register-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder={m.AI_SYSTEM_FIELD_NAME_PLACEHOLDER} />
							{key ? <p className="font-mono text-xs text-stone-500 dark:text-stone-400">{m.AI_SYSTEM_KEY_PREVIEW(key)}</p> : null}
						</div>
						<div className="flex flex-col gap-1.5 md:col-span-2">
							<Label htmlFor="register-description">{m.AI_SYSTEM_FIELD_DESCRIPTION}</Label>
							<Textarea id="register-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
						</div>
						<fieldset className="md:col-span-2">
							<legend className="mb-1 text-sm font-medium text-stone-900 dark:text-stone-100">{m.AI_SYSTEM_FIELD_MODEL_TYPES}</legend>
							<div className="grid gap-1.5 sm:grid-cols-2">
								{MODEL_TYPES.map((t) => (
									<label key={t} className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
										<Checkbox checked={types.includes(t)} onCheckedChange={(on) => setTypes((list) => toggle(list, t, !!on))} />
										{m.NAIC_MODEL_TYPE_LABELS[t]}
									</label>
								))}
							</div>
						</fieldset>
						<fieldset className="md:col-span-2">
							<legend className="mb-1 text-sm font-medium text-stone-900 dark:text-stone-100">{m.AI_SYSTEM_FIELD_AREAS}</legend>
							<div className="grid gap-1.5 sm:grid-cols-2">
								{OPERATION_AREAS.map((a) => (
									<label key={a} className="flex items-start gap-2 text-sm text-stone-800 dark:text-stone-200" title={m.NAIC_OPERATION_AREA_HINTS[a]}>
										<Checkbox className="mt-0.5" checked={areas.includes(a)} onCheckedChange={(on) => setAreas((list) => toggle(list, a, !!on))} />
										{m.NAIC_OPERATION_AREA_LABELS[a]}
									</label>
								))}
							</div>
						</fieldset>
					</div>
					<DialogFooter>
						<Button variant="outline" size="sm" onClick={() => setOpen(false)} disabled={isLoading}>
							{m.AI_SYSTEM_ADD_CANCEL}
						</Button>
						<Button size="sm" onClick={submit} disabled={isLoading || !key}>
							{isLoading ? m.AI_SYSTEM_ADDING : m.AI_SYSTEM_ADD_SUBMIT}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}
