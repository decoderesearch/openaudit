// Model calls for the scripts, through the Anthropic and OpenAI APIs (ANTHROPIC_API_KEY,
// OPENAI_API_KEY). `ask` asks the next model when one refuses. `usage` counts the tokens.

type Obj = Record<string, unknown>;

export const usage: Record<string, { input: number; output: number; calls: number }> = {};

export type Part = { type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string };

export class Refusal extends Error {}

/** The first reply of `models` that does not refuse. */
export async function ask(models: string[], system: string, parts: Part[], maxTokens = 32_000): Promise<string> {
  return (await askModel(models, system, parts, maxTokens)).text;
}

/** The first reply of `models` that does not refuse, and the model that gave it. With
 * `anyError`, an error of a model also goes to the next model. */
export async function askModel(
  models: string[],
  system: string,
  parts: Part[],
  maxTokens = 32_000,
  anyError = false,
): Promise<{ model: string; text: string }> {
  for (const [n, model] of models.entries()) {
    try {
      return { model, text: await askOne(model, system, parts, maxTokens) };
    } catch (e) {
      if (!(anyError || e instanceof Refusal) || n === models.length - 1) throw e;
      console.log(`    ${e instanceof Refusal ? `${model} refused` : (e as Error).message.slice(0, 120)}; next model`);
    }
  }
  throw new Error('no models');
}

async function askOne(model: string, system: string, parts: Part[], maxTokens: number): Promise<string> {
  const [provider, name] = [model.split('/')[0], model.split('/').slice(1).join('/')];
  for (let attempt = 1; ; attempt++) {
    const res =
      provider === 'anthropic'
        ? await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
              'anthropic-version': '2023-06-01',
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: name.replace(/\./g, '-'),
              max_tokens: maxTokens,
              system,
              messages: [
                {
                  role: 'user',
                  content: parts.map((p) =>
                    p.type === 'text'
                      ? p
                      : { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } },
                  ),
                },
              ],
            }),
          })
        : await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              model: name,
              max_completion_tokens: maxTokens,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: system },
                {
                  role: 'user',
                  content: parts.map((p) =>
                    p.type === 'text'
                      ? p
                      : { type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } },
                  ),
                },
              ],
            }),
          });
    const body = (await res.json().catch(() => ({}))) as Obj;
    if (res.ok) {
      const u = (usage[model] ??= { input: 0, output: 0, calls: 0 });
      u.calls++;
      if (provider === 'anthropic') {
        const x = body.usage as { input_tokens: number; output_tokens: number };
        u.input += x.input_tokens;
        u.output += x.output_tokens;
        if (body.stop_reason === 'refusal') throw new Refusal(`${model} refused`);
        if (body.stop_reason !== 'end_turn') throw new Error(`${model}: stopped: ${String(body.stop_reason)}`);
        return (body.content as { type: string; text?: string }[])
          .map((c) => (c.type === 'text' ? c.text : ''))
          .join('');
      }
      const x = body.usage as { prompt_tokens: number; completion_tokens: number };
      u.input += x.prompt_tokens;
      u.output += x.completion_tokens;
      const [choice] = body.choices as {
        finish_reason: string;
        message: { content: string | null; refusal?: string };
      }[];
      if (choice.message.refusal || choice.finish_reason === 'content_filter') throw new Refusal(`${model} refused`);
      if (choice.finish_reason !== 'stop') throw new Error(`${model}: stopped: ${choice.finish_reason}`);
      return choice.message.content ?? '';
    }
    const retry = res.status === 429 || res.status >= 500;
    if (!retry || attempt >= 5) throw new Error(`${model}: HTTP ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
  }
}

/** The reply to `prompt` of the first of `models` that does not fail. The model can search the web
 * (the search tools of the Anthropic Messages and OpenAI Responses APIs). */
export async function searchWeb(models: string[], prompt: string): Promise<{ model: string; text: string }> {
  for (const [n, model] of models.entries()) {
    try {
      return { model, text: await searchOne(model, prompt) };
    } catch (e) {
      if (n === models.length - 1) throw e;
      console.log(`    ${(e as Error).message.slice(0, 120)}; next model`);
    }
  }
  throw new Error('no models');
}

async function searchOne(model: string, prompt: string): Promise<string> {
  const [provider, name] = [model.split('/')[0], model.split('/').slice(1).join('/')];
  const post = async (url: string, headers: Record<string, string>, body: Obj): Promise<Obj> => {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(300_000),
      });
      const reply = (await res.json().catch(() => ({}))) as Obj;
      if (res.ok) {
        const x = reply.usage as { input_tokens: number; output_tokens: number };
        const u = (usage[model] ??= { input: 0, output: 0, calls: 0 });
        u.calls++;
        u.input += x.input_tokens;
        u.output += x.output_tokens;
        return reply;
      }
      if (!(res.status === 429 || res.status >= 500) || attempt >= 4)
        throw new Error(`${model}: HTTP ${res.status} ${JSON.stringify(reply).slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
    }
  };
  type Block = { type: string; text?: string };
  const textOf = (blocks: Block[]) => blocks.map((b) => b.text ?? '').join('');
  if (provider === 'anthropic') {
    const messages: Obj[] = [{ role: 'user', content: prompt }];
    // The API pauses a long turn. The same messages and the reply continue it.
    for (let turn = 1; turn <= 4; turn++) {
      const r = await post(
        'https://api.anthropic.com/v1/messages',
        { 'x-api-key': process.env.ANTHROPIC_API_KEY ?? '', 'anthropic-version': '2023-06-01' },
        {
          model: name.replace(/\./g, '-'),
          max_tokens: 8000,
          messages,
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }],
        },
      );
      if (r.stop_reason === 'end_turn') return textOf((r.content as Block[]).filter((b) => b.type === 'text'));
      if (r.stop_reason !== 'pause_turn') throw new Error(`${model}: stopped: ${String(r.stop_reason)}`);
      messages.push({ role: 'assistant', content: r.content });
    }
    throw new Error(`${model}: the search did not end`);
  }
  const r = await post(
    'https://api.openai.com/v1/responses',
    { authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}` },
    { model: name, input: prompt, max_output_tokens: 8000, tools: [{ type: 'web_search' }] },
  );
  if (r.status !== 'completed') throw new Error(`${model}: stopped: ${String(r.status)}`);
  return (r.output as { type: string; content?: Block[] }[])
    .filter((o) => o.type === 'message')
    .map((o) => textOf((o.content ?? []).filter((b) => b.type === 'output_text')))
    .join('');
}

/** The first JSON object in a reply. */
export function json<T>(text: string): T {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error(`no JSON in reply: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1)) as T;
}
