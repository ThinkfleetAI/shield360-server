import {
	SHIELD360_CHAT_CONFIG_TABLE,
	SHIELD360_CHAT_CONVERSATION_TABLE,
	SHIELD360_CHAT_MESSAGE_TABLE,
} from "@/lib/platform/chat/table-details";

describe("chat table details", () => {
	it("exports chat table names", () => {
		expect(SHIELD360_CHAT_CONFIG_TABLE).toBe("shield360_chat_config");
		expect(SHIELD360_CHAT_CONVERSATION_TABLE).toBe("shield360_chat_conversation");
		expect(SHIELD360_CHAT_MESSAGE_TABLE).toBe("shield360_chat_message");
	});
});
