/**
 * @jest-environment node
 */
const mockUpdateMany = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { agentTestResult: { updateMany: (...a: unknown[]) => mockUpdateMany(...a) } } }));

import {
	maybePruneAgentTestTranscripts,
	pruneAgentTestTranscripts,
	resetTranscriptPruneClock,
} from "@/lib/agent-tests/transcript-retention";
import { AGENT_TEST_TRANSCRIPT_RETENTION_DAYS } from "@/lib/platform/retention/periods";

const NOW = new Date("2026-10-01T12:00:00Z");

beforeEach(() => {
	jest.clearAllMocks();
	resetTranscriptPruneClock();
	mockUpdateMany.mockResolvedValue({ count: 3 });
});

describe("agent test transcript retention", () => {
	it("empties transcripts older than 90 days and keeps the results", async () => {
		expect(AGENT_TEST_TRANSCRIPT_RETENTION_DAYS).toBe(90);
		const out = await pruneAgentTestTranscripts({ now: NOW });
		expect(out.cleared).toBe(3);
		const [{ where, data }] = mockUpdateMany.mock.calls[0];
		expect(where.createdAt.lt).toEqual(new Date("2026-07-03T12:00:00Z"));
		expect(where.NOT).toEqual({ transcript: { equals: {} } });
		// Only the transcript changes: outcome, score and assertions stay.
		expect(data).toEqual({ transcript: {} });
	});

	it("runs at most once an hour from the cron tick", async () => {
		expect(await maybePruneAgentTestTranscripts(NOW)).toBe(3);
		expect(await maybePruneAgentTestTranscripts(new Date(NOW.getTime() + 60_000))).toBeNull();
		expect(await maybePruneAgentTestTranscripts(new Date(NOW.getTime() + 3_600_000))).toBe(3);
		expect(mockUpdateMany).toHaveBeenCalledTimes(2);
	});
});
