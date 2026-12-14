import getMessage from "@/constants/messages";
import {
	safeFetch,
	SourceResponseError,
	SsrfError,
	type LookupFn,
} from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { getEmailTransport, type EmailTransport } from "@/lib/alerts/email/transport";
import {
	decryptChannelSecret,
	isChannelType,
	PAGERDUTY_EVENTS_URL,
	scrub,
	type ChannelConfig,
	type ChannelSecret,
} from "@/lib/alerts/channels/types";
import {
	formatEmail,
	formatPagerDuty,
	formatSlack,
	formatTeams,
	formatWebhook,
	WEBHOOK_EVENT,
	type AlertMessage,
} from "@/lib/alerts/channels/format";
import { signWebhookBody, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "@/lib/alerts/channels/signature";
import { findConnection, type StoredConnection } from "@/lib/alerts/connections/store";
import { decryptConnectionSecret, postSlackMessage } from "@/lib/alerts/connections/slack";
import { postToTeamsChannel, teamsBot, type TeamsBot } from "@/lib/alerts/connections/teams/bot";

// Sending one message to one channel.
//
// Every HTTP channel goes through safe-fetch: https only, no credentials in
// the URL, the host resolved and refused if any address is private, loopback,
// link-local or a cloud metadata endpoint, and every redirect checked again.
// Errors never carry the channel's secret: the URL, routing key and signing
// secret are scrubbed from anything recorded or logged.

export type SendResult = {
	ok: boolean;
	status?: number;
	/** Safe to store and show: no secret in it. */
	error?: string;
	/** Retrying cannot help (refused address, 4xx, no email transport). */
	permanent?: boolean;
	skipped?: boolean;
};

export type SendDeps = {
	fetchImpl?: typeof fetch;
	lookup?: LookupFn;
	email?: EmailTransport | null;
	now?: () => Date;
	/** The connected workspace a channel posts through, looked up in its own organisation. */
	connection?: (organisationId: string, connectionId: string) => Promise<StoredConnection | null>;
	/** The Teams bot to post as; defaults to this deployment's. */
	teamsBot?: TeamsBot | null;
};

export type SendableChannel = { id: string; organisationId?: string; type: string; config: unknown; secret: string | null };

const MAX_RESPONSE_BYTES = 64 * 1024;
const TIMEOUT_MS = 10_000;

async function postJson(url: string, payload: unknown, secret: ChannelSecret, deps: SendDeps, headers: Record<string, string> = {}, raw?: string): Promise<SendResult> {
	const m = getMessage();
	const body = raw ?? JSON.stringify(payload);
	try {
		await safeFetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json", "User-Agent": "Shield360-Alerts/1.0", ...headers },
			body,
			timeoutMs: TIMEOUT_MS,
			maxResponseBytes: MAX_RESPONSE_BYTES,
			redactValues: [url, secret.routingKey || "", secret.signingSecret || ""],
			fetchImpl: deps.fetchImpl,
			lookup: deps.lookup,
		});
		return { ok: true };
	} catch (err) {
		if (err instanceof SsrfError) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_ADDRESS_REFUSED };
		if (err instanceof SourceResponseError) {
			const retryable = err.status === 408 || err.status === 429 || err.status >= 500;
			return { ok: false, status: err.status, permanent: !retryable, error: m.ALERT_DELIVERY_HTTP_STATUS(err.status) };
		}
		const text = scrub(err instanceof Error ? err.message : String(err), secret);
		return { ok: false, error: /timed out/i.test(text) ? m.ALERT_DELIVERY_TIMEOUT : m.ALERT_DELIVERY_UNREACHABLE };
	}
}

export async function sendToChannel(channel: SendableChannel, message: AlertMessage, deps: SendDeps = {}): Promise<SendResult> {
	const m = getMessage();
	if (!isChannelType(channel.type)) return { ok: false, permanent: true, error: m.ALERT_CHANNEL_INVALID_TYPE };
	const secret = decryptChannelSecret(channel.secret);
	const now = deps.now ? deps.now() : new Date();

	switch (channel.type) {
		case "slack": {
			const config = (channel.config || {}) as ChannelConfig;
			if (config.connectionId && config.channelId) {
				// Only ever a connection of the channel's own organisation.
				const lookup = deps.connection || findConnection;
				const connection = channel.organisationId ? await lookup(channel.organisationId, config.connectionId) : null;
				const bot = connection?.provider === "slack" ? decryptConnectionSecret(connection.secret).botToken : undefined;
				if (!bot) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_SLACK_DISCONNECTED };
				return postSlackMessage(bot, config.channelId, formatSlack(message), { fetchImpl: deps.fetchImpl, lookup: deps.lookup });
			}
			if (!secret.url) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_NO_SECRET };
			return postJson(secret.url, formatSlack(message), secret, deps);
		}

		case "teams": {
			const config = (channel.config || {}) as ChannelConfig;
			if (config.connectionId && config.channelId) {
				// Only ever a team linked to the channel's own organisation.
				const lookup = deps.connection || findConnection;
				const connection = channel.organisationId ? await lookup(channel.organisationId, config.connectionId) : null;
				const where = connection?.provider === "teams" ? decryptConnectionSecret(connection.secret) : {};
				if (!where.serviceUrl || !where.tenantId) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_TEAMS_DISCONNECTED };
				const bot = deps.teamsBot !== undefined ? deps.teamsBot : teamsBot();
				if (!bot) return { ok: false, permanent: true, error: m.ALERT_TEAMS_NOT_CONFIGURED };
				return postToTeamsChannel(bot, { serviceUrl: where.serviceUrl, tenantId: where.tenantId, channelId: config.channelId }, formatTeams(message), {
					fetchImpl: deps.fetchImpl,
					lookup: deps.lookup,
				});
			}
			if (!secret.url) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_NO_SECRET };
			return postJson(secret.url, formatTeams(message), secret, deps);
		}

		case "pagerduty": {
			if (!secret.routingKey) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_NO_SECRET };
			const result = await postJson(PAGERDUTY_EVENTS_URL, formatPagerDuty(message, secret.routingKey), secret, deps);
			// A test opens an incident only to close it at once.
			if (result.ok && message.action === "test") {
				return postJson(PAGERDUTY_EVENTS_URL, formatPagerDuty(message, secret.routingKey, "resolve"), secret, deps);
			}
			return result;
		}

		case "webhook": {
			if (!secret.url || !secret.signingSecret) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_NO_SECRET };
			const body = JSON.stringify(formatWebhook(message, now));
			const timestamp = Math.floor(now.getTime() / 1000);
			return postJson(
				secret.url,
				null,
				secret,
				deps,
				{
					[TIMESTAMP_HEADER]: String(timestamp),
					[SIGNATURE_HEADER]: signWebhookBody(secret.signingSecret, timestamp, body),
					"X-Shield360-Event": WEBHOOK_EVENT[message.action],
					"X-Shield360-Delivery": message.deliveryId,
				},
				body
			);
		}

		case "email": {
			const recipients = ((channel.config || {}) as ChannelConfig).recipients || [];
			if (!recipients.length) return { ok: false, permanent: true, error: m.ALERT_CHANNEL_RECIPIENTS_REQUIRED(20) };
			const transport = deps.email !== undefined ? deps.email : await getEmailTransport();
			if (!transport) return { ok: false, permanent: true, skipped: true, error: m.ALERT_EMAIL_UNAVAILABLE };
			try {
				await transport.send({ to: recipients, ...formatEmail(message) });
				return { ok: true };
			} catch (err) {
				const name = (err as { name?: string })?.name || "";
				// SES refuses unverified senders and (in the sandbox) recipients; retrying will not change that.
				const permanent = /MessageRejected|MailFromDomainNotVerified|AccountSuspended|SendingPaused|InvalidParameter|BadRequest/i.test(name);
				return { ok: false, permanent, error: m.ALERT_DELIVERY_EMAIL_FAILED(name.replace(/[^A-Za-z]/g, "").slice(0, 60) || "Error") };
			}
		}
	}
}
