import { modelInput } from './input.mjs';

export async function askLuna({
  input,
  key,
  request,
  name,
  instructions,
  schema,
  maxTokens,
  timeout,
  effort = 'none',
}) {
  const content = JSON.stringify(modelInput(name, input));
  const response = await request('https://api.openai.com/v1/responses', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: 'gpt-6-luna',
      store: false,
      reasoning: { effort },
      max_output_tokens: maxTokens,
      instructions,
      input: content,
      text: { format: { type: 'json_schema', name, strict: true, schema } },
    }),
  });
  if (!response.ok) throw new Error('Luna unavailable');
  const data = await response.json();
  const part = data.output?.find(x => x.type === 'message')?.content?.[0];
  if (data.status !== 'completed' || part?.type !== 'output_text') throw new Error('Incomplete response');
  return JSON.parse(part.text);
}
