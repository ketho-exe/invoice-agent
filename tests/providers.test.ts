import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { AnthropicProvider, type AnthropicClientLike } from "../src/llm/anthropicProvider";
import { chooseProviderName, createProvider } from "../src/llm";
import { MockProvider } from "../src/llm/mockProvider";
import { OpenAiProvider, type OpenAiClientLike } from "../src/llm/openAiProvider";

describe("provider selection", () => {
  it("uses the mock when no keys are set", () => {
    expect(chooseProviderName({})).toBe("mock");
    expect(createProvider({})).toBeInstanceOf(MockProvider);
  });

  it("uses Anthropic if it has a key, then OpenAI, in that order", () => {
    expect(chooseProviderName({ ANTHROPIC_API_KEY: "k" })).toBe("anthropic");
    expect(chooseProviderName({ OPENAI_API_KEY: "k" })).toBe("openai");
    expect(chooseProviderName({ ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k" })).toBe("anthropic");
  });

  it("LLM_PROVIDER wins over the keys", () => {
    expect(chooseProviderName({ LLM_PROVIDER: "mock", ANTHROPIC_API_KEY: "k" })).toBe("mock");
    expect(chooseProviderName({ LLM_PROVIDER: "OpenAI", ANTHROPIC_API_KEY: "k" })).toBe("openai");
  });

  it("treats a blank LLM_PROVIDER as not set", () => {
    expect(chooseProviderName({ LLM_PROVIDER: "", OPENAI_API_KEY: "k" })).toBe("openai");
  });

  it("rejects an unknown LLM_PROVIDER or a missing key", () => {
    expect(() => chooseProviderName({ LLM_PROVIDER: "gemini" })).toThrow();
    expect(() => createProvider({ LLM_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => createProvider({ LLM_PROVIDER: "openai" })).toThrow(/OPENAI_API_KEY/);
  });

  it("builds real providers without calling the network", () => {
    const anthropic = createProvider({ ANTHROPIC_API_KEY: "test-key", ANTHROPIC_MODEL: "my-model" });
    expect(anthropic.name).toContain("anthropic");
    expect(anthropic.name).toContain("my-model");
    expect(createProvider({ OPENAI_API_KEY: "test-key" }).name).toContain("openai");
  });
});

// --- Anthropic, with a fake client ---

// Build a fake Message. Only the fields the provider reads need to be real.
function anthropicMessage(
  stopReason: string,
  content: unknown[],
): Anthropic.Message {
  return { id: "msg_1", type: "message", role: "assistant", stop_reason: stopReason, content } as Anthropic.Message;
}

// A fake client that records every request and replays the given replies.
function fakeAnthropic(replies: Anthropic.Message[]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: AnthropicClientLike = {
    messages: {
      async create(params) {
        // Copy the history now: the provider keeps adding to the same array later.
        requests.push({ ...params, messages: [...params.messages] });
        return replies[requests.length - 1]!;
      },
    },
  };
  return { client, requests };
}

describe("AnthropicProvider (fake client)", () => {
  const thinking = { type: "thinking", thinking: "hmm", signature: "sig" };
  const toolUseTurn = anthropicMessage("tool_use", [
    thinking,
    { type: "text", text: "Reading the file." },
    { type: "tool_use", id: "toolu_1", name: "read_pdf", input: { fileName: "a.pdf" } },
    { type: "tool_use", id: "toolu_2", name: "lookup_supplier", input: { name: "X", vatNumber: null } },
  ]);

  it("builds the request the way the API notes require", async () => {
    const { client, requests } = fakeAnthropic([anthropicMessage("end_turn", [{ type: "text", text: "ok" }])]);
    await new AnthropicProvider(client).start("SYSTEM", "go");

    const request = requests[0]!;
    expect(request.model).toBe("claude-opus-5-5");
    expect(request.max_tokens).toBe(16000);
    expect(request.system).toBe("SYSTEM");
    expect(request.output_config).toEqual({ effort: "medium" });
    // Things that must NOT be sent:
    for (const key of ["temperature", "top_p", "thinking", "tool_choice"]) {
      expect(request, key).not.toHaveProperty(key);
    }
    // Five strict tools, each with additionalProperties: false and every property required.
    expect(request.tools).toHaveLength(5);
    for (const tool of request.tools as Anthropic.Tool[]) {
      expect(tool.strict).toBe(true);
      expect(tool.input_schema).toHaveProperty("additionalProperties", false);
      const properties = Object.keys((tool.input_schema as { properties: object }).properties);
      expect((tool.input_schema as { required: string[] }).required.sort()).toEqual(properties.sort());
    }
  });

  it("uses the model it is given", async () => {
    const { client, requests } = fakeAnthropic([anthropicMessage("end_turn", [])]);
    await new AnthropicProvider(client, "some-other-model").start("s", "go");
    expect(requests[0]?.model).toBe("some-other-model");
  });

  it("returns tool calls as objects and echoes the whole reply back", async () => {
    const { client, requests } = fakeAnthropic([toolUseTurn, anthropicMessage("end_turn", [{ type: "text", text: "Done." }])]);
    const provider = new AnthropicProvider(client);

    const turn = await provider.start("s", "go");
    expect(turn.toolCalls).toEqual([
      { id: "toolu_1", name: "read_pdf", input: { fileName: "a.pdf" } },
      { id: "toolu_2", name: "lookup_supplier", input: { name: "X", vatNumber: null } },
    ]);

    const final = await provider.continueWith([
      { toolCallId: "toolu_1", content: '{"text":"hi"}', isError: false },
      { toolCallId: "toolu_2", content: "boom", isError: true },
    ]);
    expect(final.toolCalls).toEqual([]);
    expect(final.text).toBe("Done.");

    // The second request: user, assistant (the full content, thinking block included), user.
    const history = requests[1]!.messages;
    expect(history).toHaveLength(3);
    expect(history[1]).toEqual({ role: "assistant", content: toolUseTurn.content });
    // ALL tool results are in ONE user message, and errors carry is_error.
    expect(history[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "toolu_1", content: '{"text":"hi"}' },
        { type: "tool_result", tool_use_id: "toolu_2", content: "boom", is_error: true },
      ],
    });
  });

  it("escalates on refusal, max_tokens and unknown stop reasons", async () => {
    for (const reason of ["refusal", "max_tokens", "something_new"]) {
      const { client } = fakeAnthropic([anthropicMessage(reason, [{ type: "text", text: "..." }])]);
      const turn = await new AnthropicProvider(client).start("s", "go");
      expect(turn.toolCalls).toEqual([]);
      expect(turn.escalateReason).toBe(`model_stopped_${reason}`);
    }
  });
});

// --- OpenAI, with a fake client ---

function openAiReply(finishReason: string, message: Record<string, unknown>): OpenAI.Chat.ChatCompletion {
  return { id: "c1", choices: [{ index: 0, finish_reason: finishReason, message: { role: "assistant", ...message } }] } as unknown as OpenAI.Chat.ChatCompletion;
}

function fakeOpenAi(replies: OpenAI.Chat.ChatCompletion[]) {
  const requests: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming[] = [];
  const client: OpenAiClientLike = {
    chat: {
      completions: {
        async create(params) {
          // Copy the history now: the provider keeps adding to the same array later.
          requests.push({ ...params, messages: [...params.messages] });
          return replies[requests.length - 1]!;
        },
      },
    },
  };
  return { client, requests };
}

describe("OpenAiProvider (fake client)", () => {
  const toolCallReply = openAiReply("tool_calls", {
    content: null,
    tool_calls: [
      { id: "call_1", type: "function", function: { name: "read_pdf", arguments: '{"fileName":"a.pdf"}' } },
      { id: "call_2", type: "function", function: { name: "lookup_supplier", arguments: "not json" } },
    ],
  });

  it("sends the five tools as functions", async () => {
    const { client, requests } = fakeOpenAi([openAiReply("stop", { content: "ok" })]);
    await new OpenAiProvider(client, "my-model").start("SYSTEM", "go");
    const request = requests[0]!;
    expect(request.model).toBe("my-model");
    expect(request.messages[0]).toEqual({ role: "system", content: "SYSTEM" });
    expect(request.tools).toHaveLength(5);
  });

  it("returns tool calls, tolerates bad JSON arguments, and replies with tool messages", async () => {
    const { client, requests } = fakeOpenAi([toolCallReply, openAiReply("stop", { content: "Done." })]);
    const provider = new OpenAiProvider(client);

    const turn = await provider.start("s", "go");
    expect(turn.toolCalls).toEqual([
      { id: "call_1", name: "read_pdf", input: { fileName: "a.pdf" } },
      { id: "call_2", name: "lookup_supplier", input: {} },
    ]);

    const final = await provider.continueWith([
      { toolCallId: "call_1", content: "{}", isError: false },
      { toolCallId: "call_2", content: "bad input", isError: true },
    ]);
    expect(final.text).toBe("Done.");

    const history = requests[1]!.messages;
    expect(history.slice(-2)).toEqual([
      { role: "tool", tool_call_id: "call_1", content: "{}" },
      { role: "tool", tool_call_id: "call_2", content: "ERROR: bad input" },
    ]);
  });

  it("escalates on length and content_filter", async () => {
    for (const reason of ["length", "content_filter"]) {
      const { client } = fakeOpenAi([openAiReply(reason, { content: null })]);
      const turn = await new OpenAiProvider(client).start("s", "go");
      expect(turn.escalateReason).toBe(`model_stopped_${reason}`);
    }
  });
});
