"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import { MUTED, SELECT_CLASSES, callAuthz } from "./shared";
import { cn } from "@/lib/utils";

// SHIELD: agent identity coverage — choosing an agent's owner from the
// members who may own one. Shown to people who may manage; the route checks
// the permission, the environment and the member again.

export default function OwnerPicker({
	owners,
	label,
	path,
	method,
	body = {},
	onDone,
}: {
	owners: Person[];
	label: string;
	path: string;
	method: "POST" | "PUT";
	body?: Record<string, string>;
	onDone: () => void;
}) {
	const m = getMessage();
	const [ownerUserId, setOwnerUserId] = useState("");
	const [busy, setBusy] = useState(false);

	if (!owners.length) return <p className={MUTED}>{m.AGENT_AUTHZ_NO_OWNERS}</p>;

	const save = async () => {
		setBusy(true);
		try {
			await callAuthz(path, { method, body: JSON.stringify({ ...body, ownerUserId }) });
			toast.success(m.AGENT_AUTHZ_OWNER_ASSIGNED);
			setOwnerUserId("");
			onDone();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-wrap items-center gap-2">
			<select aria-label={label} className={cn(SELECT_CLASSES, "h-8 w-48 text-xs")} value={ownerUserId} onChange={(e) => setOwnerUserId(e.target.value)} disabled={busy}>
				<option value="">{m.AGENT_AUTHZ_CHOOSE_OWNER}</option>
				{owners.map((o) => (
					<option key={o.id} value={o.id}>
						{o.name}
					</option>
				))}
			</select>
			<DemoReadOnly>
				<Button size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={busy || !ownerUserId} onClick={save}>
					{label}
				</Button>
			</DemoReadOnly>
		</div>
	);
}
