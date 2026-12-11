/** Provider-neutral chat history used by the agent loop. */
export interface FunctionCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}
export type Turn =
  | { role: 'user'; text: string }
  /** `raw` keeps the provider's original content (e.g. Gemini thought signatures) for replay. */
  | { role: 'model'; text?: string; calls?: FunctionCall[]; raw?: unknown }
  | { role: 'tool'; results: Array<{ id?: string; name: string; response: Record<string, unknown> }> };

/** An MCP tool as offered to the model. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmRequest {
  system: string;
  history: Turn[];
  tools: ToolSpec[];
  /** Context the mock provider uses (the real model gets it via the system prompt). */
  context: { role: string; userName: string; today: string; tz?: string };
}

export interface LlmResponse {
  text?: string;
  calls?: FunctionCall[];
  raw?: unknown;
}

/** The LLM behind the host. Implementations: gemini (real) and mock (scripted, offline). */
export interface LlmProvider {
  readonly name: string;
  generate(req: LlmRequest): Promise<LlmResponse>;
}
