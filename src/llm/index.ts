import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { AnthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "./anthropicProvider";
import { MockProvider } from "./mockProvider";
import { DEFAULT_OPENAI_MODEL, OpenAiProvider } from "./openAiProvider";
import type { LlmProvider } from "./types";

type Env = Record<string, string | undefined>;

// Work out which provider to use from the environment variables.
// 1. LLM_PROVIDER, if set. 2. Anthropic if it has a key. 3. OpenAI if it has a key. 4. mock.
export function chooseProviderName(env: Env): "anthropic" | "openai" | "mock" {
  const wanted = env.LLM_PROVIDER?.trim().toLowerCase();
  if (wanted) {
    if (wanted === "anthropic" || wanted === "openai" || wanted === "mock") return wanted;
    throw new Error(`LLM_PROVIDER must be anthropic, openai or mock (got "${wanted}")`);
  }
  if (env.ANTHROPIC_API_KEY) return "anthropic";
  if (env.OPENAI_API_KEY) return "openai";
  return "mock";
}

// Build the chosen provider. Creating an SDK client does not call the network.
export function createProvider(env: Env = process.env): LlmProvider {
  const name = chooseProviderName(env);

  if (name === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("LLM_PROVIDER=anthropic needs ANTHROPIC_API_KEY");
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    return new AnthropicProvider(client, env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL);
  }

  if (name === "openai") {
    if (!env.OPENAI_API_KEY) throw new Error("LLM_PROVIDER=openai needs OPENAI_API_KEY");
    const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });
    return new OpenAiProvider(client, env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL);
  }

  return new MockProvider();
}
