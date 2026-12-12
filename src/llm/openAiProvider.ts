import type OpenAI from "openai";
import { toolDefinitions } from "../tools";
import type { ToolCall, ToolResult } from "../types";
import type { AgentTurn, LlmProvider } from "./types";

// Used when OPENAI_MODEL is blank. Change it to the model you want to use.
export const DEFAULT_OPENAI_MODEL = "gpt-4.1";

// The only part of the SDK client we use. Tests pass a fake that has this shape.
export interface OpenAiClientLike {
  chat: {
    completions: {
      create(
        params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming,
      ): Promise<OpenAI.Chat.ChatCompletion>;
    };
  };
}

// The shared tool definitions, in the shape Chat Completions expects.
const tools: OpenAI.Chat.ChatCompletionTool[] = toolDefinitions.map((tool) => ({
  type: "function",
  function: {
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema,
    strict: true,
  },
}));

// The model sends tool arguments as JSON text. Turn it into an object.
function parseArguments(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {}; // the tool will then report the missing fields back to the model
  }
}

export class OpenAiProvider implements LlmProvider {
  name: string;
  private messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];

  constructor(
    private client: OpenAiClientLike,
    private model: string = DEFAULT_OPENAI_MODEL,
  ) {
    this.name = `openai (${model})`;
  }

  async start(system: string, userMessage: string): Promise<AgentTurn> {
    this.messages = [
      { role: "system", content: system },
      { role: "user", content: userMessage },
    ];
    return this.callModel();
  }

  async continueWith(results: ToolResult[]): Promise<AgentTurn> {
    // One "tool" message per tool call. This API has no error flag, so errors start with "ERROR:".
    for (const result of results) {
      this.messages.push({
        role: "tool",
        tool_call_id: result.toolCallId,
        content: result.isError ? `ERROR: ${result.content}` : result.content,
      });
    }
    return this.callModel();
  }

  private async callModel(): Promise<AgentTurn> {
    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: this.messages,
      tools,
    });

    const choice = response.choices[0];
    if (!choice) return { toolCalls: [], escalateReason: "model_returned_no_choices" };
    const message = choice.message;

    // Keep the assistant turn (with its tool calls) in the history.
    this.messages.push({
      role: "assistant",
      content: message.content,
      ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    });

    const text = message.content ?? undefined;

    if (choice.finish_reason === "tool_calls") {
      const toolCalls: ToolCall[] = (message.tool_calls ?? [])
        .filter((call) => call.type === "function")
        .map((call) => ({
          id: call.id,
          name: call.function.name,
          input: parseArguments(call.function.arguments),
        }));
      return { toolCalls, text };
    }

    if (choice.finish_reason === "stop") {
      return { toolCalls: [], text };
    }

    // length, content_filter or anything else: a human takes over.
    return { toolCalls: [], text, escalateReason: `model_stopped_${choice.finish_reason}` };
  }
}
