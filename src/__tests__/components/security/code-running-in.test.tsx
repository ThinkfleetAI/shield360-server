/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { RunningIn } from "@/components/(playground)/security/code/code-scans";

// SHIELD: Security → Code — where a running image runs.

const rt = (seenAt: string, n = 1) => ({
	cluster: "thinkfleet",
	workloads: Array.from({ length: n }, (_, i) => ({ namespace: "shop", kind: "Deployment", name: `web${i}`, pods: 1 })),
	pods: n,
	nodes: 2,
	seenAt,
});

describe("RunningIn", () => {
	const now = new Date("2026-11-04T20:00:00Z").getTime();
	it("says where it runs, and how many more workloads", () => {
		render(<RunningIn runtime={rt("2026-11-04T19:00:00Z", 5)} now={now} />);
		expect(screen.getByText("Running")).toBeTruthy();
		expect(screen.getByText(/thinkfleet: 5 pods on 2 nodes · shop\/web0, shop\/web1, shop\/web2 and 2 more/)).toBeTruthy();
	});
	it("says when an image was not seen running lately", () => {
		render(<RunningIn runtime={rt("2026-11-01T19:00:00Z")} now={now} />);
		expect(screen.getByText("Not seen running lately")).toBeTruthy();
	});
});
