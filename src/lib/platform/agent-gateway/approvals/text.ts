// SHIELD: Copilot integration — text from agents and people, made safe to show on one line.

/**
 * One visible line: line breaks become a visible mark (so a value cannot
 * push text onto a line of its own and pose as another field), other control
 * characters, zero-width characters and bidirectional overrides become spaces.
 */
export function oneLine(value: string): string {
	return value
		.replace(/\r\n|[\r\n\u0085\u2028\u2029]/g, " \u21b5 ")
		.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, " ");
}
