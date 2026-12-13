import { GoogleGenAI, type Content, type FunctionDeclaration } from '@google/genai';
import type { LlmProvider, LlmRequest, LlmResponse, ToolSpec, Turn } from './types.js';

/** MCP input schema -> Gemini `parametersJsonSchema` (JSON Schema, minus keys Gemini rejects). */
export function toFunctionDeclaration(t: ToolSpec): FunctionDeclaration {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>)
          .filter(([k]) => k !== '$schema' && k !== 'additionalProperties')
          .map(([k, x]) => [k, strip(x)]),
      );
    }
    return v;
  };
  return { name: t.name, description: t.description, parametersJsonSchema: strip(t.inputSchema) };
}

/** Converts provider-neutral history to Gemini contents, replaying raw model turns verbatim. */
export function toContents(history: Turn[]): Content[] {
  return history.map((t): Content => {
    if (t.role === 'user') return { role: 'user', parts: [{ text: t.text }] };
    if (t.role === 'model') {
      if (t.raw) return t.raw as Content;
      return {
        role: 'model',
        parts: [
          ...(t.text ? [{ text: t.text }] : []),
          ...(t.calls ?? []).map((c) => ({
            functionCall: { ...(c.id ? { id: c.id } : {}), name: c.name, args: c.args },
          })),
        ],
      };
    }
    return {
      role: 'user',
      parts: t.results.map((r) => ({
        functionResponse: { ...(r.id ? { id: r.id } : {}), name: r.name, response: r.response },
      })),
    };
  });
}

/** Google Gemini via the official @google/genai SDK (function calling). */
export class GeminiProvider implements LlmProvider {
  readonly name: string;
  private readonly ai: Pick<GoogleGenAI, 'models'>;
  /** `ai` can be injected (tests pass a fake); otherwise the real client is built with a request timeout. */
  constructor(
    apiKey: string,
    private readonly model: string,
    timeoutMs = 25_000,
    ai?: Pick<GoogleGenAI, 'models'>,
  ) {
    this.ai = ai ?? new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } });
    this.name = `gemini:${model}`;
  }
  async generate(req: LlmRequest): Promise<LlmResponse> {
    const res = await this.ai.models.generateContent({
      model: this.model,
      contents: toContents(req.history),
      config: {
        systemInstruction: req.system,
        temperature: 0.2,
        tools: req.tools.length ? [{ functionDeclarations: req.tools.map(toFunctionDeclaration) }] : [],
      },
    });
    const calls = (res.functionCalls ?? []).map((c) => ({
      ...(c.id ? { id: c.id } : {}),
      name: c.name ?? '',
      args: (c.args ?? {}) as Record<string, unknown>,
    }));
    const raw = res.candidates?.[0]?.content;
    return { ...(calls.length ? { calls } : { text: res.text ?? '' }), ...(raw ? { raw } : {}) };
  }
}
