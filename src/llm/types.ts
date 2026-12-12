import type { ToolCall, ToolResult } from "../types";

// One reply from the model.
export interface AgentTurn {
  toolCalls: ToolCall[]; // no tool calls means the model has finished
  text?: string; // any text the model wrote
  // Set when the model stopped in a way we cannot trust (refusal, ran out of tokens, ...).
  // The agent then sends the invoice to a human.
  escalateReason?: string;
}

// The one interface every provider (Anthropic, OpenAI, mock) implements.
// Each provider keeps its own message history inside, in its own native format.
export interface LlmProvider {
  name: string;
  start(system: string, userMessage: string): Promise<AgentTurn>;
  continueWith(results: ToolResult[]): Promise<AgentTurn>;
}
