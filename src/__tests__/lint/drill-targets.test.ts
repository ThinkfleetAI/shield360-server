/**
 * @jest-environment node
 *
 * SHIELD: drill-down guard — the owner's rule (2026-11-20): every number,
 * chart point, chip and row opens the next level, down to the raw record.
 * This test flags chart and summary components rendered without a drill
 * target, so new screens do not regress.
 *
 * What counts as a drill target, inside the element's opening tag (or, for a
 * Recharts chart, anywhere up to its closing tag): onClick, onPick, onOpen,
 * onSelect, onPress, href, onBarClick, onPointClick or onSegmentClick. A
 * list's rows count too: an `onClick:` or `href:` key on the items written in
 * the tag (a BarList row that opens its own record).
 *
 * Opting out: a comment `// noDrill: <reason>` (or `{/* noDrill: <reason> *\/}`)
 * on one of the three lines above the element, saying why nothing lies below
 * it (for example "decorative sparkline; the table beside it drills").
 *
 * Screens built before the rule are counted in drill-targets-baseline.json,
 * file by file. A file may only go down. When you fix one, lower its count
 * (or run with UPDATE_DRILL_BASELINE=1 to rewrite the file).
 */
import fs from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..", "components");
const BASELINE = path.join(__dirname, "drill-targets-baseline.json");

const CHARTS = ["BarChart", "LineChart", "AreaChart", "PieChart", "ComposedChart", "ScatterChart"];
const SUMMARIES = ["StatTile", "Stat", "BarList", "SplitBar", "KpiTile", "MetricTile"];
const DRILL = /\b(onClick|onPick|onOpen|onSelect|onPress|href|onBarClick|onPointClick|onSegmentClick)\s*=|\b(onClick|href)\s*:\s*[^\s,}]/;

function files(dir: string, out: string[] = []): string[] {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) files(p, out);
		else if (e.name.endsWith(".tsx")) out.push(p);
	}
	return out;
}

/** The opening tag starting at i, braces balanced so `=>` and `{...}` do not end it. */
function openingTag(src: string, i: number): string {
	let depth = 0;
	for (let j = i; j < src.length; j++) {
		const c = src[j];
		if (c === "{") depth++;
		else if (c === "}") depth--;
		else if (c === ">" && depth === 0) return src.slice(i, j + 1);
	}
	return src.slice(i);
}

/** How many chart and summary elements in one file have no drill target and no `noDrill:` reason. Pure. */
function undrilled(src: string): number {
	let n = 0;
	for (const name of [...CHARTS, ...SUMMARIES]) {
		const re = new RegExp(`<${name}(?=[\\s>/])`, "g");
		let m: RegExpExecArray | null;
		while ((m = re.exec(src))) {
			const above = src.slice(0, m.index).split("\n").slice(-4).join("\n");
			if (/noDrill:\s*\S/.test(above)) continue;
			const tag = openingTag(src, m.index);
			let block = tag;
			if (CHARTS.includes(name) && !tag.endsWith("/>")) {
				const end = src.indexOf(`</${name}>`, m.index);
				block = src.slice(m.index, end < 0 ? undefined : end);
			}
			if (!DRILL.test(block)) n++;
		}
	}
	return n;
}

function scan(): Record<string, number> {
	const out: Record<string, number> = {};
	for (const f of files(ROOT).sort()) {
		const n = undrilled(fs.readFileSync(f, "utf8"));
		if (n) out[path.relative(ROOT, f).split(path.sep).join("/")] = n;
	}
	return out;
}

describe("drill-down guard", () => {
	it("counts an element without a target, and accepts a target or a noDrill reason", () => {
		expect(undrilled(`<StatTile label="x" value={1} />`)).toBe(1);
		expect(undrilled(`<StatTile label="x" value={1} onClick={() => go()} />`)).toBe(0);
		expect(undrilled(`<BarChart data={d}><Bar dataKey="v" onClick={(p) => pick(p)} /></BarChart>`)).toBe(0);
		expect(undrilled(`<BarChart data={d}><Bar dataKey="v" /></BarChart>`)).toBe(1);
		expect(undrilled(`<BarList items={rows.map((r) => ({ key: r.k, value: r.n, onClick: () => open(r) }))} />`)).toBe(0);
		expect(undrilled(`<BarList items={rows.map((r) => ({ key: r.k, value: r.n }))} />`)).toBe(1);
		expect(undrilled(`{/* noDrill: decorative; the table beside it drills */}\n<Stat label="x" value={1} />`)).toBe(0);
		expect(undrilled(`// noDrill:\n<Stat label="x" value={1} />`)).toBe(1);
	});

	it("lets no screen add a chart or summary that leads nowhere", () => {
		const now = scan();
		if (process.env.UPDATE_DRILL_BASELINE === "1") {
			fs.writeFileSync(BASELINE, `${JSON.stringify(now, null, "\t")}\n`);
			return;
		}
		const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, number>;
		const worse = Object.entries(now)
			.filter(([f, n]) => n > (baseline[f] ?? 0))
			.map(([f, n]) => `${f}: ${n} without a drill target (baseline ${baseline[f] ?? 0}). Give each an onClick/href to the next level, or a "noDrill: <reason>" comment.`);
		expect(worse).toEqual([]);
	});

	it("keeps the baseline honest: a fixed screen lowers its count", () => {
		const now = scan();
		const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")) as Record<string, number>;
		const stale = Object.entries(baseline)
			.filter(([f, n]) => (now[f] ?? 0) < n)
			.map(([f, n]) => `${f}: baseline ${n}, now ${now[f] ?? 0}. Lower it in drill-targets-baseline.json.`);
		expect(stale).toEqual([]);
	});
});
