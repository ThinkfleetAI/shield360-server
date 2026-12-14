/**
 * @jest-environment jsdom
 *
 * SHIELD: red team — the attack-path graph: the three columns in words, an
 * attack node opening its steps, and selection dimming what is off its routes.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import AttackGraph from "@/components/(playground)/security/red-team/attack-graph";
import getMessage from "@/constants/messages";
import type { ScenarioResult } from "@/lib/red-team/results";

const m = getMessage();
const ev = (path: string, outcome: "caught" | "missed", layer: "edge" | null) => ({ traceId: "t", method: "GET", path, sentAt: "2026-11-27T10:00:00.000Z", status: 200, outcome, layer, rule: "", recordedAt: null });
const results = [
	{ scenarioId: "sqli-canary", category: "injection", severity: "high", mitre: [], expected: ["edge"], outcome: "caught", caughtBy: "edge", detectMs: 4, steps: 2, caught: 1, reported: 0, missed: 1, unknown: 0, reflected: 0, paths: ["/search", "/api/leads"], fix: null, stepEvidence: [ev("/search", "caught", "edge"), ev("/api/leads", "missed", null)] },
] as unknown as ScenarioResult[];

describe("AttackGraph", () => {
	it("names where each attack went in, what it tried and what happened", () => {
		render(<AttackGraph results={results} onOpenAttack={jest.fn()} />);
		for (const c of ["path", "attack", "result"]) expect(screen.getAllByText(m.RT_GRAPH_COLUMNS[c]).length).toBeGreaterThan(0);
		expect(screen.getByRole("button", { name: m.RT_GRAPH_NODE("/api/leads", 1, true) })).toBeTruthy();
		expect(screen.getByRole("button", { name: m.RT_GRAPH_NODE(m.RT_GRAPH_RESULT("missed", null), 1, true) })).toBeTruthy();
		expect(screen.getByRole("button", { name: m.RT_GRAPH_NODE(m.RT_GRAPH_RESULT("caught", m.RT_LAYERS.edge), 1, false) })).toBeTruthy();
	});

	it("opens an attack's steps and dims what is off the selected routes", () => {
		const open = jest.fn();
		render(<AttackGraph results={results} onOpenAttack={open} />);
		const title = m.RT_SCENARIOS["sqli-canary"]?.title ?? "sqli-canary";
		const attack = screen.getByRole("button", { name: m.RT_GRAPH_NODE(title, 2, true) });
		fireEvent.click(attack);
		expect(open).toHaveBeenCalledWith("sqli-canary");
		expect(attack.getAttribute("aria-pressed")).toBe("true");
		const path = screen.getByRole("button", { name: m.RT_GRAPH_NODE("/search", 1, false) });
		fireEvent.click(path);
		expect(open).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: m.RT_GRAPH_CLEAR }));
		expect(path.getAttribute("aria-pressed")).toBe("false");
	});

	it("draws nothing for a run without steps", () => {
		const { container } = render(<AttackGraph results={[]} onOpenAttack={jest.fn()} />);
		expect(container.innerHTML).toBe("");
	});
});
