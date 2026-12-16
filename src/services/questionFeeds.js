import { escapeMarkdown } from 'discord.js';

export const QUESTION_URLS = Object.freeze({
  trivia: 'https://opentdb.com/api.php?amount=25&type=multiple&encode=url3986',
  wouldYouRather: 'https://dumbapis.com/would-you-rather',
  wordBackwards: 'https://raw.githubusercontent.com/first20hours/google-10000-english/master/google-10000-english-no-swears.txt',
});

const UNSUITABLE = /\b(?:porn\w*|sex\w*|nude\w*|suicid\w*|rape\w*|murder\w*|kill\w*|fuck\w*|shit\w*)\b/i;
const UNSUITABLE_WORD = /(?:porn|nude|suicid|rape|murder|fuck|shit|erotic|sext|bitch|whore)|^(?:sex|sexy|anal|cunt|nazi|dick|slut|asshole|penis|vagina|orgasm|boobs)$/i;
const LIMIT = 160 * 1024;

function publicText(value, maximum, decode = false) {
  if (typeof value !== 'string') return null;
  try {
    const s = (decode ? decodeURIComponent(value) : value).replace(/\s+/g, ' ').trim();
    if (!s || s.length > maximum || /https?:|www\.|[<>\p{Cc}\p{Cf}]/iu.test(s) ||
        UNSUITABLE.test(s) || s.includes('@')) return null;
    return escapeMarkdown(s);
  } catch {
    return null;
  }
}

export function parseTrivia(data) {
  if (data?.response_code !== 0 || !Array.isArray(data.results)) return [];
  return data.results.flatMap((item) => {
    if (item?.type !== 'multiple' || !Array.isArray(item.incorrect_answers) || item.incorrect_answers.length !== 3) return [];
    const question = publicText(item.question, 220, true);
    const answers = [item.correct_answer, ...item.incorrect_answers].map((s) => publicText(s, 55, true));
    if (!question || answers.some((answer) => !answer) || new Set(answers.map((s) => s.toLowerCase())).size !== 4) return [];
    const [correct, ...wrong] = answers;
    return [{ question, correct, wrong }];
  });
}

export function parseWouldYouRather(data) {
  if (typeof data?.question !== 'string' || !/^would you rather\s/i.test(data.question)) return [];
  const pieces = data.question.replace(/^would you rather\s+/i, '').replace(/\?\s*$/, '').split(/\s+or\s+/i);
  if (pieces.length !== 2) return [];
  const [a, b] = pieces.map((s) => publicText(s, 125));
  return a && b && a.toLowerCase() !== b.toLowerCase() ? [{ a, b }] : [];
}

export function parseWords(text) {
  if (typeof text !== 'string') return [];
  return [...new Set(text.split(/\r?\n/).map((line) => line.trim()).filter((word) =>
    /^[a-z]{4,9}$/.test(word) && !UNSUITABLE_WORD.test(word) &&
    word !== [...word].reverse().join('')
  ))];
}

async function readBounded(response) {
  if (!response.ok || !response.body) throw new Error('Question source unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > LIMIT) throw new Error('Question source response too large');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const FEEDS = {
  trivia: { parse: JSON.parse, adapt: parseTrivia, key: (item) => item.question.toLowerCase(), refillAt: 5, interval: 10_000, cap: 100 },
  wouldYouRather: { parse: JSON.parse, adapt: parseWouldYouRather, key: (item) => [item.a.toLowerCase(), item.b.toLowerCase()].sort().join('|'), refillAt: 0, interval: 10_000, cap: 75 },
  wordBackwards: { parse: (x) => x, adapt: parseWords, key: (item) => item, refillAt: 0, interval: 300_000, cap: 1500 },
};

export function createQuestionFeeds({ fetchImpl = globalThis.fetch, now = Date.now, random = Math.random, onState = () => {} } = {}) {
  const feeds = new Map(Object.entries(FEEDS).map(([key, def]) => [
    key, { def, available: [], recent: new Set(), nextRequest: 0, inflight: null, online: null },
  ]));

  function setOnline(state, key, available) {
    if (state.online === available) return;
    state.online = available;
    onState(key, available);
  }

  function refill(key) {
    const state = feeds.get(key);
    if (!state) return;
    if (state.inflight) return state.inflight;
    const { def } = state;
    if (state.available.length > def.refillAt || now() < state.nextRequest) return;
    state.nextRequest = now() + def.interval;
    state.inflight = Promise.resolve().then(async () => {
      const response = await fetchImpl(QUESTION_URLS[key], { signal: AbortSignal.timeout(2500), redirect: 'error' });
      const items = def.adapt(def.parse(await readBounded(response)));
      const queued = new Set(state.available.map(def.key));
      for (const item of items) {
        const id = def.key(item);
        if (queued.has(id) || state.recent.has(id)) continue;
        queued.add(id);
        state.available.push(item);
      }
      setOnline(state, key, items.length > 0);
      if (!items.length) state.nextRequest = now() + 60_000;
    }).catch(() => {
      setOnline(state, key, false);
      state.nextRequest = now() + 60_000;
    }).finally(() => {
      state.inflight = null;
    });
    return state.inflight;
  }

  function take(key) {
    const state = feeds.get(key);
    if (!state) return undefined;
    const [item] = state.available.splice(Math.floor(random() * state.available.length), 1);
    if (item !== undefined) {
      state.recent.add(state.def.key(item));
      if (state.recent.size > state.def.cap) state.recent.delete(state.recent.values().next().value);
    }
    void refill(key);
    return item;
  }

  return { refill, take };
}
