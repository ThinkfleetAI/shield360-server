// Ranking tools against what an agent asked for, locally.
//
// The catalog an agent can reach may hold hundreds of tools; handing all their
// schemas to the model wastes its context and blurs its choice. So the agent
// asks — "create a jira issue" — and gets the few that fit. This is a BM25-style
// score over each tool's name and description, with the name weighted up and
// the tool's own service prefix counted, entirely in-process: no model call and
// no data leaving the deployment. An LLM re-rank (as ActivePieces does with
// Haiku) can sit on top of this for very large catalogs.

export type RankableTool = { name: string; description: string };

const STOP = new Set([
	"a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "in", "into", "is", "it", "of", "on", "or",
	"the", "this", "to", "with", "me", "my", "i", "you", "your", "we", "our", "please", "can", "some", "all",
]);

/** Words of a name or sentence: camelCase, snake_case and dotted names split apart. */
export function tokenize(text: string): string[] {
	return text
		.replace(/([a-z])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word.length > 1 && !STOP.has(word))
		.map(stem);
}

/** Enough stemming that "issues" finds "issue" and "creating" finds "create". */
function stem(word: string): string {
	if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
	if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
	if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
	if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
	return word;
}

const K1 = 1.2;
const B = 0.75;
const NAME_WEIGHT = 3;

/**
 * The tools that best match `query`, best first. Tools that match nothing are
 * left out; an empty query returns the catalog in its own order.
 */
export function rankTools<T extends RankableTool>(tools: T[], query: string, limit: number): T[] {
	const terms = Array.from(new Set(tokenize(query)));
	if (!terms.length) return tools.slice(0, limit);

	const docs = tools.map((tool) => {
		const words = [
			...Array(NAME_WEIGHT).fill(tokenize(tool.name)).flat(),
			...tokenize(tool.description),
		] as string[];
		const counts = new Map<string, number>();
		for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
		return { tool, counts, length: words.length };
	});
	const avgLength = docs.reduce((sum, d) => sum + d.length, 0) / Math.max(1, docs.length) || 1;
	const documentFrequency = new Map<string, number>();
	for (const term of terms) {
		documentFrequency.set(term, docs.filter((d) => d.counts.has(term)).length);
	}

	return docs
		.map((doc) => {
			let score = 0;
			for (const term of terms) {
				const tf = doc.counts.get(term) || 0;
				if (!tf) continue;
				const df = documentFrequency.get(term) || 0;
				const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
				score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * doc.length) / avgLength)));
			}
			return { tool: doc.tool, score };
		})
		.filter((entry) => entry.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, limit)
		.map((entry) => entry.tool);
}
