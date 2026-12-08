/**
 * Scripted stand-in for @google/genai. Each generateContent() call pops the next
 * step from __script; a step receives the conversation and returns model parts.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export type ScriptStep = (contents: any[], config: any) => any[];

export const __script: ScriptStep[] = [];
export const __calls: { model: string; contents: any[]; config: any }[] = [];

export class GoogleGenAI {
  constructor(public readonly opts: { apiKey: string }) {}
  models = {
    generateContent: async ({ model, contents, config }: any) => {
      __calls.push({ model, contents: JSON.parse(JSON.stringify(contents)), config });
      const step = __script.shift();
      if (!step) throw new Error('No scripted Gemini response left');
      const parts = step(contents, config);
      return {
        candidates: [{ content: { role: 'model', parts } }],
        get functionCalls() {
          const calls = parts.filter((p: any) => p.functionCall).map((p: any) => p.functionCall);
          return calls.length ? calls : undefined;
        },
        get text() {
          return parts.filter((p: any) => typeof p.text === 'string').map((p: any) => p.text).join('');
        },
      };
    },
  };
}
