"use client";

import type { StoryBucket } from "@/lib/security/live/shared";
import { formatDateTime } from "@/utils/date";
import { THREAT_FILL } from "./threat-style";

// SHIELD: live connection map — one node's last 15 minutes, a bar per minute:
// what got through on top, what was blocked under it, the rest below. The
// chart frame around it carries the table of the same values.

export default function StoryBars({ buckets, label }: { buckets: StoryBucket[]; label: string }) {
	const w = 300;
	const h = 72;
	const gap = 2;
	const bw = Math.max(2, w / Math.max(1, buckets.length) - gap);
	const total = (b: StoryBucket) => b.requests + b.findings + b.calls;
	const max = Math.max(1, ...buckets.map(total));
	return (
		<svg viewBox={`0 0 ${w} ${h}`} className="h-20 w-full" role="img" aria-label={label}>
			{buckets.map((b, i) => {
				const x = i * (bw + gap);
				const all = (total(b) / max) * (h - 4);
				const blocked = (Math.min(total(b), b.blocked + b.denied) / max) * (h - 4);
				const through = (Math.min(total(b), b.attacks) / max) * (h - 4);
				const rest = Math.max(0, all - blocked - through);
				return (
					<g key={b.at}>
						<title>{formatDateTime(b.at)}</title>
						<rect x={x} y={h - rest} width={bw} height={rest} rx={1} className={THREAT_FILL.clean} opacity={0.45} />
						<rect x={x} y={h - rest - blocked} width={bw} height={blocked} rx={1} className={THREAT_FILL.blocked} />
						<rect x={x} y={h - rest - blocked - through} width={bw} height={through} rx={1} className={THREAT_FILL.attack} />
					</g>
				);
			})}
		</svg>
	);
}
