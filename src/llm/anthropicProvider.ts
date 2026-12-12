import type Anthropic from "@anthropic-ai/sdk";
import { toolDefinitions } from "../tools";
import type { ToolCall, ToolResult } from "../types";
import type { AgentTurn, LlmProvider } from "./types";

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

// The only part of the SDK client we use. Tests pass a fake that has this shape.
export interface AnthropicClientLike {
  messages: {
    create(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message>;
  };
}

// The shared tool definitions, in the shape the Anthropic API expects.
// strict: true makes the API guarantee that the model's tool input matches the schema.
const tools: Anthropic.Tool[] = toolDefinitions.map((tool) => ({ ...tool, strict: true }));

export class AnthropicProvider implements LlmProvider {
  name: string;
  private system = "";
  private messages: Anthropic.MessageParam[] = [];

  constructor(
    private client: AnthropicClientLike,
    private model: string = DEFAULT_ANTHROPIC_MODEL,
  ) {
    this.name = `anthropic (${model})`;
  }

  async start(system: string, userMessage: string): Promise<AgentTurn> {
    this.system = system;
    this.messages = [{ role: "user", content: userMessage }];
    return this.callModel();
  }

  async continueWith(results: ToolResult[]): Promise<AgentTurn> {
    // ALL the tool results go back in ONE user message, one block per tool call.
    const blocks: Anthropic.ToolResultBlockParam[] = results.map((result) => ({
      type: "tool_result",
      tool_use_id: result.toolCallId,
      content: result.content,
      ...(result.isError ? { is_error: true } : {}),
    }));
    this.messages.push({ role: "user", content: blocks });
    return this.callModel();
  }

  private async callModel(): Promise<AgentTurn> {
    // Not sent, on purpose: temperature, top_p, thinking, budget_tokens and a forced tool_choice.
    // This model rejects them. Thinking is adaptive by default; effort sets how hard it thinks.
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 16000,
      system: this.system,
      tools,
      output_config: { effort: "medium" },
      messages: this.messages,
    });

    // Keep the WHOLE reply, unchanged, as the assistant turn. It can contain thinking blocks
    // that the API needs to see again on the next request.
    this.messages.push({ role: "assistant", content: response.content });

    const text = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === "text")
      .map((block) => block.text)
      .join("\n");

    if (response.stop_reason === "tool_use") {
      const toolCalls: ToolCall[] = response.content
        .filter((block): block is Anthropic.ToolUseBlock => block.type === "tool_use")
        .map((block) => ({
          id: block.id,
          name: block.name,
          // The SDK has already parsed the input into an object.
          input: (typeof block.input === "object" && block.input !== null
            ? block.input
            : {}) as Record<string, unknown>,
        }));
      return { toolCalls, text };
    }

    if (response.stop_reason === "end_turn") {
      return { toolCalls: [], text };
    }

    // refusal, max_tokens, or anything else: do not trust the reply. A human takes over.
    return { toolCalls: [], text, escalateReason: `model_stopped_${response.stop_reason ?? "unknown"}` };
  }
}
