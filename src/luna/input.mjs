import { banter, marketTalk, privateInput, privateQuestion, privateTopic } from './lines.mjs';
import { isMarketResult } from '../quiz/market.mjs';

function requireSafe(ok) {
  if (!ok) throw new Error('Rejected model input');
}

function fields(data, keys) {
  requireSafe(data && typeof data === 'object' && !Array.isArray(data));
  requireSafe(Object.keys(data).every(k => keys.includes(k)));
}

// Last check at the HTTP boundary. Build a fresh object with scalar fields,
// even if a future caller accidentally passes a whole update or profile.
export function modelInput(name, input) {
  if (name === 'market_scores' || name === 'market_digest') {
    requireSafe(Array.isArray(input));
    return input.map((item, index) => {
      fields(item, ['id', 'source', 'title', 'time', 'article', 'excerpt']);
      const { id, source, title, time, article, excerpt } = item;
      requireSafe(id === index && [source, title, time].every(v => typeof v === 'string'));
      requireSafe(
        [article, excerpt].every(v => v === undefined || (name === 'market_digest' && typeof v === 'string'))
      );
      return { id, source, title, time, article, excerpt };
    });
  }
  if (name === 'vt_aside') {
    fields(input, ['lines']);
    requireSafe(Array.isArray(input.lines) && input.lines.length === 4);
    const lines = input.lines.map(line => {
      fields(line, ['speaker', 'text']);
      const { speaker, text } = line;
      requireSafe(typeof speaker === 'string' && /^[A-D]$/.test(speaker));
      requireSafe(typeof text === 'string' && text.length >= 2 && text.length <= 180 && !privateTopic(text));
      return { speaker, text };
    });
    requireSafe(new Set(lines.map(l => l.speaker)).size >= 2);
    requireSafe(lines.some(l => marketTalk(l.text)) && lines.some(l => banter(l.text)));
    requireSafe(!privateInput(lines.map(l => l.text).join(' ')));
    return { lines };
  }
  if (name === 'vt_charms') {
    fields(input, []);
    return {};
  }
  requireSafe(name === 'vt_chat' || name === 'vt_meme');
  if (name === 'vt_chat' && input?.result !== undefined) {
    fields(input, ['result']);
    requireSafe(isMarketResult(input.result));
    return { result: input.result };
  }
  fields(input, ['question', 'context', 'ownText']);
  const { question, ownText } = input;
  requireSafe(ownText === undefined || input.context === undefined);
  const context = ownText === undefined ? input.context : ownText;
  const texts = [context, question].filter(value => value !== undefined);
  requireSafe(texts.every(v => typeof v === 'string' && v.length <= 600));
  const check = ownText === undefined ? privateInput : privateQuestion;
  requireSafe(context === undefined || !check(context));
  requireSafe(question === undefined || !privateQuestion(question));
  requireSafe(texts.length < 2 || !privateQuestion(texts.join(' ')));
  return { question, context };
}
