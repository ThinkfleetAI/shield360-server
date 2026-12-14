// SHIELD: code security — which packages in a scan are AI components.
//
// The npm and Python names follow the collector's signatures
// (cli/internal/collector/aisoftware/signatures.go), which find the same
// libraries installed on a computer; keep the two in step. Go, Maven and
// NuGet names are added here because the collector does not look for them.
//
// Python names are compared the way the collector writes them, as import
// names: PyPI's "langchain-core" and "langchain.core" both become
// "langchain_core".

const EXACT: Record<string, ReadonlySet<string>> = {
	npm: new Set([
		"openai", "@google/generative-ai", "@google/genai", "@google-cloud/vertexai", "@google-cloud/aiplatform",
		"cohere-ai", "groq-sdk", "ai", "langchain", "llamaindex", "onnxruntime-node", "onnxruntime-web",
		"onnxruntime-common", "onnxruntime-react-native", "@xenova/transformers", "@huggingface/transformers",
		"@huggingface/inference", "ollama", "replicate", "@azure/openai", "@azure-rest/ai-inference",
		"@aws-sdk/client-bedrock-runtime", "@aws-sdk/client-bedrock-agent-runtime", "@modelcontextprotocol/sdk",
		"node-llama-cpp", "together-ai", "elevenlabs", "assemblyai", "@deepgram/sdk", "@github/copilot-sdk",
		"@github/copilot-language-server", "@vscode/copilot-api", "foundry-local-sdk", "@lmstudio/sdk", "tiktoken",
		"js-tiktoken", "@dqbd/tiktoken", "gpt-tokenizer", "@pinecone-database/pinecone", "chromadb",
		"@qdrant/js-client-rest", "weaviate-client",
	]),
	python: new Set([
		"openai", "anthropic", "google_generativeai", "google_genai", "mistralai", "cohere", "groq", "langchain",
		"langchain_core", "langchain_community", "langchain_openai", "langchain_anthropic", "llama_index",
		"llama_index_core", "litellm", "transformers", "diffusers", "sentence_transformers", "huggingface_hub",
		"torch", "tensorflow", "keras", "tflite_runtime", "onnxruntime", "onnxruntime_gpu", "onnxruntime_directml",
		"llama_cpp", "llama_cpp_python", "ctranslate2", "faster_whisper", "openai_whisper", "mlx", "mlx_lm",
		"tiktoken", "ollama", "vllm", "openvino",
		// Not in the collector's list: agent frameworks and MCP.
		"mcp", "crewai", "autogen", "pyautogen", "autogen_agentchat", "dspy", "dspy_ai", "langgraph", "semantic_kernel",
	]),
	go: new Set([
		"github.com/sashabaranov/go-openai", "github.com/openai/openai-go", "github.com/anthropics/anthropic-sdk-go",
		"github.com/tmc/langchaingo", "github.com/mark3labs/mcp-go", "github.com/modelcontextprotocol/go-sdk",
		"github.com/ollama/ollama", "google.golang.org/genai", "github.com/google/generative-ai-go",
		"github.com/cohere-ai/cohere-go/v2", "github.com/firebase/genkit/go",
	]),
	maven: new Set(["com.openai:openai-java", "com.anthropic:anthropic-java", "com.azure:azure-ai-openai", "com.google.genai:google-genai"]),
	nuget: new Set(["openai", "anthropic.sdk", "anthropic", "azure.ai.openai", "azure.ai.inference", "modelcontextprotocol", "ollamasharp"]),
};

const PREFIXES: Record<string, readonly string[]> = {
	npm: ["@openai/", "@anthropic-ai/", "@mistralai/", "@ai-sdk/", "@langchain/", "@llamaindex/", "@tensorflow/", "@tensorflow-models/", "@mediapipe/", "@fal-ai/", "@elevenlabs/"],
	python: ["langchain_", "llama_index_"],
	go: [],
	maven: ["dev.langchain4j:", "org.springframework.ai:", "io.modelcontextprotocol.sdk:"],
	nuget: ["microsoft.semantickernel", "microsoft.extensions.ai", "langchain"],
};

/** The package family Trivy's result type belongs to. */
function family(ecosystem: string): keyof typeof EXACT | null {
	switch (ecosystem) {
		case "npm":
		case "yarn":
		case "pnpm":
		case "bun":
		case "node-pkg":
			return "npm";
		case "pypi":
		case "pip":
		case "pipenv":
		case "poetry":
		case "uv":
		case "python-pkg":
			return "python";
		case "go":
		case "gomod":
		case "gobinary":
			return "go";
		case "maven":
		case "jar":
		case "pom":
		case "gradle":
		case "sbt":
			return "maven";
		case "nuget":
		case "dotnet-core":
		case "packages-props":
			return "nuget";
		default:
			return null;
	}
}

function normalise(fam: string, name: string): string {
	const lower = name.trim().toLowerCase();
	return fam === "python" ? lower.replace(/[-.]/g, "_") : lower;
}

/** Whether a package from this ecosystem is an AI SDK, framework, runtime or vector store. */
export function isAiComponent(ecosystem: string, name: string): boolean {
	const fam = family(ecosystem);
	if (!fam) return false;
	const n = normalise(fam, name);
	return EXACT[fam].has(n) || PREFIXES[fam].some((prefix) => n.startsWith(prefix));
}
