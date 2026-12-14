/** @jest-environment node */
// SHIELD: gated demo — tours are only ever handed out as signed links.
jest.mock("server-only", () => ({}));
const mockGetSignedUrl = jest.fn();
jest.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: (...a: unknown[]) => mockGetSignedUrl(...a) }));

import { GetObjectCommand } from "@aws-sdk/client-s3";
import { isDemoTour, resetDemoVideoClients, signedTour, TOUR_LINK_SECONDS } from "@/lib/demo/videos";

beforeEach(() => {
	jest.clearAllMocks();
	resetDemoVideoClients();
	mockGetSignedUrl.mockImplementation(async (_client: unknown, command: GetObjectCommand) => `https://signed.example/${command.input.Key}`);
});

describe("signedTour", () => {
	it("signs the tour and its captions in the private bucket, for an hour", async () => {
		const now = new Date("2026-10-26T19:00:00Z");
		const tour = await signedTour("security", { SHIELD360_DEMO_VIDEO_BUCKET: "demo-media" }, now);
		expect(tour).toEqual({
			video: "https://signed.example/tours/shield360-security.mp4",
			captions: "https://signed.example/tours/shield360-security.vtt",
			expiresAt: "2026-10-26T20:00:00.000Z",
		});
		const [, command, options] = mockGetSignedUrl.mock.calls[0];
		expect(command.input.Bucket).toBe("demo-media");
		expect(options).toEqual({ expiresIn: TOUR_LINK_SECONDS });
	});

	it("is off without a bucket: no links at all", async () => {
		expect(await signedTour("full", {})).toBeNull();
		expect(mockGetSignedUrl).not.toHaveBeenCalled();
	});
});

describe("isDemoTour", () => {
	it("knows only the recorded tours", () => {
		expect(isDemoTour("compliance")).toBe(true);
		expect(isDemoTour("teaser")).toBe(false);
		expect(isDemoTour("../secrets")).toBe(false);
		expect(isDemoTour(undefined)).toBe(false);
	});
});
