// Types shared by the tools, the agent and the LLM providers.

export interface Supplier {
  contactId: string;
  name: string;
  aliases: string[];
  vatNumber: string;
  defaultAccountCode: string;
  paymentTermsDays: number;
}

// One tool call the model asked for.
export interface ToolCall {
  id: string; // the model's id for this call; the result must quote it back
  name: string;
  input: Record<string, unknown>;
}

// What we send back to the model after running a tool call.
export interface ToolResult {
  toolCallId: string;
  content: string; // JSON text, or an error message
  isError: boolean;
}

// One line of the readable trace the demo prints.
export interface Step {
  tool: string;
  input: string; // short description of the input
  result: string; // short description of the result
  isError: boolean;
}

export type AgentStatus = "drafted" | "needs_review";

// What happened to one invoice file.
export interface AgentOutcome {
  fileName: string;
  status: AgentStatus;
  billId?: string;
  reviewId?: string;
  reasons: string[];
  steps: Step[];
  summary?: string; // the model's closing text, if it wrote one
}
