/**
 * @jest-environment node
 *
 * The AI spend & risk report's wiring: its job is registered like the other
 * scheduled jobs against a cron-only route, its script posts only there with
 * the cron secret, and the email transport carries its attachments over SES
 * and SMTP alike.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

const sesSend = jest.fn(async () => ({}));
jest.mock("@aws-sdk/client-sesv2", () => ({
	SESv2Client: jest.fn(() => ({ send: sesSend })),
	SendEmailCommand: jest.fn((input: unknown) => ({ input })),
}));
const sendMail = jest.fn(async () => ({}));
jest.mock("nodemailer", () => ({ __esModule: true, default: { createTransport: jest.fn(() => ({ sendMail })) } }));

import { readFileSync } from "fs";
import { join } from "path";
import { AI_SPEND_RISK_CRON_ID, AI_SPEND_RISK_CRON_ROUTE, restoreAiSpendRiskReportCron } from "@/lib/reports/ai-spend-risk/cron";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { getEmailTransport, resetEmailTransport } from "@/lib/alerts/email/transport";

describe("the monthly job", () => {
	it("registers hourly against a cron-only route, idempotently", async () => {
		await restoreAiSpendRiskReportCron("http://localhost:3000");
		await restoreAiSpendRiskReportCron("http://localhost:3000");
		expect(CRON_JOB_ROUTES).toContain(AI_SPEND_RISK_CRON_ROUTE);
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: AI_SPEND_RISK_CRON_ID,
				schedule: "43 * * * *",
				envVars: { API_URL: "http://localhost:3000", CRON_ID: AI_SPEND_RISK_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/reports\/ai-spend-risk\.js$/),
			})
		);
		expect(new Set(upsertJob.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id))).toEqual(new Set([AI_SPEND_RISK_CRON_ID]));
	});

	it("the script posts only to its route, with the cron secret", () => {
		const script = readFileSync(join(__dirname, "../../../../../scripts/reports/ai-spend-risk.js"), "utf8");
		expect(script).toContain(AI_SPEND_RISK_CRON_ROUTE);
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});

	it("is installed at startup", () => {
		const startup = readFileSync(join(__dirname, "../../../../lib/startup/node.ts"), "utf8");
		expect(startup).toContain("restoreAiSpendRiskReportCron(apiURL)");
	});
});

describe("email attachments", () => {
	const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
	const message = { to: ["cfo@acme.example"], subject: "Report", text: "t", html: "<p>t</p>", attachments: [{ filename: "report.pdf", contentType: "application/pdf", content: pdf }] };

	beforeEach(() => {
		resetEmailTransport();
		jest.clearAllMocks();
	});

	it("are sent as SES attachments", async () => {
		const transport = await getEmailTransport({ ALERTS_EMAIL_TRANSPORT: "ses", ALERTS_SES_REGION: "eu-west-1", ALERTS_EMAIL_FROM: "reports@shield360.example" });
		await transport!.send(message);
		const input = (sesSend.mock.calls[0] as unknown[])[0] as { input: any };
		expect(input.input.Content.Simple.Attachments).toEqual([
			{ FileName: "report.pdf", ContentType: "application/pdf", RawContent: pdf, ContentDisposition: "ATTACHMENT", ContentTransferEncoding: "BASE64" },
		]);
		// A message without attachments is sent as before.
		await transport!.send({ ...message, attachments: undefined });
		expect(((sesSend.mock.calls[1] as unknown[])[0] as { input: any }).input.Content.Simple.Attachments).toBeUndefined();
	});

	it("are sent as SMTP attachments", async () => {
		const transport = await getEmailTransport({ ALERTS_EMAIL_TRANSPORT: "smtp", ALERTS_SMTP_HOST: "smtp.example", ALERTS_EMAIL_FROM: "reports@shield360.example" });
		await transport!.send(message);
		const mail = (sendMail.mock.calls[0] as unknown[])[0] as any;
		expect(mail.attachments).toEqual([{ filename: "report.pdf", contentType: "application/pdf", content: Buffer.from(pdf) }]);
		expect(mail.to).toBe("cfo@acme.example");
	});
});
