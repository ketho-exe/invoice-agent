import type { LlmProvider } from "./llm/types";
import { SYSTEM_PROMPT } from "./systemPrompt";
import { newRunState, type ToolContext } from "./tools/context";
import { runTool } from "./tools";
import { describeInput, describeResult } from "./trace";
import type { AgentOutcome, Step, Supplier, ToolCall, ToolResult } from "./types";

export interface AgentDeps {
  provider: LlmProvider;
  suppliers: Supplier[];
  samplesDir: string;
  outputDir: string;
  xeroUrl: string;
  maxIterations?: number; // default 10
}

// Run one tool call. A failure becomes an error result for the model, never a crash.
async function executeTool(call: ToolCall, ctx: ToolContext, steps: Step[]): Promise<ToolResult> {
  const input = describeInput(call.name, call.input);
  try {
    const result = await runTool(call.name, call.input, ctx);
    steps.push({ tool: call.name, input, result: describeResult(call.name, result as Record<string, unknown>), isError: false });
    return { toolCallId: call.id, content: JSON.stringify(result), isError: false };
  } catch (error) {
    const message = (error as Error).message;
    steps.push({ tool: call.name, input, result: `ERROR: ${message}`, isError: true });
    return { toolCallId: call.id, content: message, isError: true };
  }
}

// Process one invoice file: the whole agent loop.
export async function runAgent(fileName: string, deps: AgentDeps): Promise<AgentOutcome> {
  const maxIterations = deps.maxIterations ?? 10;
  const steps: Step[] = [];
  const ctx: ToolContext = {
    samplesDir: deps.samplesDir,
    outputDir: deps.outputDir,
    suppliers: deps.suppliers,
    xeroUrl: deps.xeroUrl,
    state: newRunState(fileName),
  };
  const { state } = ctx;

  let summary: string | undefined;
  let escalateReason: string | undefined;

  try {
    // Start: the model sees the system prompt and the file name.
    let turn = await deps.provider.start(SYSTEM_PROMPT, `Process the supplier invoice file "${fileName}".`);
    let iterations = 0;

    // The loop: while the model asks for tools, run them and send the results back.
    while (turn.toolCalls.length > 0 && !turn.escalateReason) {
      if (iterations >= maxIterations) {
        escalateReason = "max_iterations_reached";
        break;
      }
      iterations += 1;

      const results: ToolResult[] = [];
      for (const call of turn.toolCalls) {
        results.push(await executeTool(call, ctx, steps));
      }
      turn = await deps.provider.continueWith(results);
    }

    summary = turn.text;
    escalateReason ??= turn.escalateReason;
  } catch (error) {
    // For example a network error from a real LLM provider.
    escalateReason = `agent_error: ${(error as Error).message}`;
  }

  // The model finished without drafting or asking for review: not allowed, so escalate.
  if (!escalateReason && !state.billId && !state.reviewId) {
    escalateReason = "finished_without_decision";
  }

  // Escalate by calling the review tool ourselves (unless a decision was already made).
  if (escalateReason && !state.billId && !state.reviewId) {
    const call: ToolCall = {
      id: "auto-escalation",
      name: "request_human_review",
      input: {
        fileName,
        reasons: [escalateReason],
        extracted: { supplierName: null, vatNumber: null, invoiceNumber: null, total: null },
      },
    };
    await executeTool(call, ctx, steps);
  }

  return {
    fileName,
    status: state.billId ? "drafted" : "needs_review",
    billId: state.billId,
    reviewId: state.reviewId,
    reasons: state.billId ? [] : state.reviewReasons,
    steps,
    summary,
  };
}
