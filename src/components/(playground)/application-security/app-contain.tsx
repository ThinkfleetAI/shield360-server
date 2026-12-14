"use client";

/**
 * SHIELD: Application security — the kill switch of the agent identity linked
 * to this app. It revokes the agent's access; it is not a WAF or runtime
 * protection setting, so it sits on the overview. The route checks its
 * permission again.
 */

import Link from "next/link";
import KillSwitch from "@/components/(playground)/agent-authorization/kill-switch";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { ApplicationSecurityApp } from "@/lib/application-security/shared";
import { MUTED } from "./parts";

export default function AppContain({ app, canContain, onChanged }: { app: ApplicationSecurityApp; canContain: boolean; onChanged: () => void }) {
	const m = getMessage();
	return (
		<Panel
			title={m.APPSEC_CONTAIN_PANEL}
			actions={
				<Link href="/agent-authorization" className="text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.APPSEC_CONTAIN_MANAGE}
				</Link>
			}
		>
			{app.agent ? (
				<div className="flex flex-col items-start gap-2">
					<p className={MUTED}>{m.APPSEC_CONTAIN_HINT(app.agent.name)}</p>
					{canContain ? <KillSwitch agent={app.agent} onChanged={onChanged} /> : null}
				</div>
			) : (
				<p className={MUTED}>{m.APPSEC_CONTAIN_NONE}</p>
			)}
		</Panel>
	);
}
