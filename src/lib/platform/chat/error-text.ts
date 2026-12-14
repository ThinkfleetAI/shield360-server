// SHIELD: hosted fair use — what a refused chat request says. The message
// route answers some refusals as JSON ({ err }, or a bare JSON string); the
// chat panels show the message, not the JSON around it. Pure and client-safe.

export function chatErrorText(raw: string): string {
	const text = raw.trim();
	if (!text) return "";
	try {
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed === "string") return parsed;
		if (parsed && typeof parsed === "object") {
			const { err, error } = parsed as { err?: unknown; error?: unknown };
			if (typeof err === "string" && err) return err;
			if (typeof error === "string" && error) return error;
		}
	} catch {
		// Not JSON: the text is the message.
	}
	return text;
}
