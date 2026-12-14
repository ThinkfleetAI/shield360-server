"use client";

/**
 * SHIELD: "Block this IP" on an Edge event. Adds the client's address (or, when
 * the event carries only its network, the network) to the environment's Edge
 * deny list, with an undo. Shown only to people who may change the firewall;
 * the route checks the permission and audits each block.
 */

import Link from "next/link";
import { useState } from "react";
import { Ban, Globe2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import FeatureAccess from "@/components/rbac/feature-access";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { WAF_RASP_TABS, wafRaspTabLink } from "@/lib/security/waf-rasp-links";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: block everywhere — the same address on every layer and environment.
import BlockDialog from "@/components/(playground)/security/block-everywhere/block-dialog";

export const EDGE_FIREWALL_HREF = wafRaspTabLink(WAF_RASP_TABS.waf);

/** `blocked`: already on the list when shown. `compact`: one of several, so no manage link of its own. */
export default function EdgeBlockButton({ address, blocked: alreadyBlocked = false, compact = false }: { address: string; blocked?: boolean; compact?: boolean }) {
	const m = getMessage();
	const { fireRequest, isLoading } = useFetchWrapper<{ address: string; changed: boolean }>();
	const [blocked, setBlocked] = useState<string | null>(alreadyBlocked ? address : null);
	const [acted, setActed] = useState(false);
	const [everywhere, setEverywhere] = useState(false);

	const send = (requestType: "POST" | "DELETE", target: string) =>
		fireRequest({
			requestType,
			url: requestType === "POST" ? "/api/edge/blocked-addresses" : `/api/edge/blocked-addresses?address=${encodeURIComponent(target)}`,
			...(requestType === "POST" ? { body: JSON.stringify({ address: target }) } : {}),
			successCb: (res?: { address: string; changed: boolean }) => {
				const done = res?.address || target;
				setActed(true);
				if (requestType === "POST") {
					setBlocked(done);
					toast.success(res?.changed === false ? m.EDGE_BLOCK_ALREADY(done) : m.EDGE_BLOCK_DONE(done));
				} else {
					setBlocked(null);
					toast.success(m.EDGE_UNBLOCK_DONE(done));
				}
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});

	const network = address.includes("/");
	return (
		<FeatureAccess access="collector.manage" hideWhenDenied>
			<div className="flex flex-col gap-1">
				<div className="flex flex-wrap items-center gap-2">
					{blocked ? (
						<Button size="sm" variant="outline" disabled={isLoading} onClick={() => send("DELETE", blocked)}>
							<Undo2 className="mr-1 h-3.5 w-3.5" />
							{m.EDGE_UNBLOCK}
						</Button>
					) : (
						<Button size="sm" variant="destructive" disabled={isLoading} title={m.EDGE_BLOCK_HINT} onClick={() => send("POST", address)}>
							<Ban className="mr-1 h-3.5 w-3.5" />
							{network ? m.EDGE_BLOCK_NETWORK : m.EDGE_BLOCK_IP}
						</Button>
					)}
					<Button size="sm" variant="outline" onClick={() => setEverywhere(true)} title={m.BLOCK_EVERYWHERE_HINT}>
						<Globe2 className="mr-1 h-3.5 w-3.5" />
						{m.BLOCK_EVERYWHERE}
					</Button>
					{compact ? null : (
						<Link href={EDGE_FIREWALL_HREF} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
							{m.EDGE_BLOCK_MANAGE}
						</Link>
					)}
				</div>
				{blocked && acted ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.EDGE_BLOCK_APPLIES}</p> : null}
				<BlockDialog open={everywhere} onClose={() => setEverywhere(false)} initialActor={{ kind: "ip", value: address }} />
			</div>
		</FeatureAccess>
	);
}
