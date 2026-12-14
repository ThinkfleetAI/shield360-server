/**
 * @jest-environment node
 *
 * SHIELD: AI analyst summaries, readable — found 2026-11-17: the Detections
 * panel showed a report as one run-on paragraph, starting with the model's
 * own "Now I have a comprehensive picture…" and with its table as raw pipes.
 */
import { analystSummaryPreview, tidyAnalystSummary } from "@/lib/platform/analyst/summary-format";

const RAW = [
	"Now I have a comprehensive picture. Let me compile the investigation.",
	"",
	"---",
	"",
	"## What happened",
	"The `taint-to-external` policy fired: **claude-code** read data via Bash and sent it out.",
	"",
	"## Related signals",
	"| Time (UTC) | Signal | Severity |",
	"|---|---|---|",
	"| 17:41 | Same `taint-to-external` via `claude-code` | Critical |",
	"| 18:38 | `guard.sensitive_data`: **password** via Bash | Warning |",
	"",
	"## Recommended action",
	"1. Switch the policy to block.",
].join("\n");

it("drops the preamble and rules, and turns a table into bullets", () => {
	expect(tidyAnalystSummary(RAW)).toBe(
		[
			"## What happened",
			"The `taint-to-external` policy fired: **claude-code** read data via Bash and sent it out.",
			"",
			"## Related signals",
			"- 17:41 — Same `taint-to-external` via `claude-code` · Critical",
			"- 18:38 — `guard.sensitive_data`: **password** via Bash · Warning",
			"",
			"## Recommended action",
			"1. Switch the policy to block.",
		].join("\n")
	);
});

it("leaves a summary with no sections alone, apart from rules", () => {
	expect(tidyAnalystSummary("Spend rose 40% on team-2.\n\n---\nCheck their seats.")).toBe("Spend rose 40% on team-2.\n\nCheck their seats.");
});

it("previews the first section as one plain line", () => {
	expect(analystSummaryPreview(RAW)).toBe("The taint-to-external policy fired: claude-code read data via Bash and sent it out.");
	expect(analystSummaryPreview(`## What happened\n${"word ".repeat(100)}`).length).toBeLessThanOrEqual(220);
});
