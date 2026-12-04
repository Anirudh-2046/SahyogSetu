import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_LANGUAGES } from '../src/config/languages.ts';
import { SpeechOutputService } from '../src/services/SpeechOutputService.ts';
import { chunkSpeechText, markdownToSpeechText, resolveResponseLanguage, selectBrowserVoice } from '../src/services/speechTextUtils.ts';

class FakeUtterance {
  constructor(text) { this.text = text; }
}

function setSpeechEnvironment(voices) {
  const queued = [];
  let cancelled = 0;
  let paused = false;
  let availableVoices = voices;
  const listeners = new Set();
  const synthesis = {
    getVoices: () => availableVoices,
    speak: (utterance) => queued.push(utterance),
    cancel: () => { cancelled += 1; queued.length = 0; },
    pause: () => { paused = true; },
    resume: () => { paused = false; },
    get paused() { return paused; },
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  globalThis.window = { speechSynthesis: synthesis };
  globalThis.SpeechSynthesisUtterance = FakeUtterance;
  return {
    queued,
    get cancelled() { return cancelled; },
    synthesis,
    setVoices(next) { availableVoices = next; for (const listener of listeners) listener(); },
  };
}

test('Markdown extraction retains headings, paragraphs, links, numbered and bullet list content', () => {
  const extracted = markdownToSpeechText([
    '# First heading',
    'A **bold paragraph** with [source label](https://example.test/doc).',
    '## Second heading',
    '1. First numbered item',
    '2. Second numbered item',
    '- Bullet one',
    '* Bullet two',
  ].join('\n\n'));

  for (const phrase of ['First heading', 'bold paragraph', 'source label', 'Second heading', 'First numbered item', 'Second numbered item', 'Bullet one', 'Bullet two']) {
    assert.ok(extracted.includes(phrase), `expected extracted speech to contain “${phrase}”`);
  }
  assert.doesNotMatch(extracted, /\*\*|^#+|\]\(|https:\/\//m);
});

test('multiple blocks remain in order with pause boundaries', () => {
  const extracted = markdownToSpeechText('# One\nParagraph one.\n\n# Two\nParagraph two.\n- Item');
  assert.ok(extracted.indexOf('One') < extracted.indexOf('Paragraph one'));
  assert.ok(extracted.indexOf('Paragraph one') < extracted.indexOf('Two'));
  assert.ok(extracted.indexOf('Two') < extracted.indexOf('Paragraph two'));
  assert.ok(extracted.indexOf('Paragraph two') < extracted.indexOf('Item'));
  assert.match(extracted, /\n/);
});

test('long responses split below the browser utterance limit and retain content order', () => {
  const source = Array.from({ length: 30 }, (_, i) => `Item ${i + 1} explains a complete cooperative procedure.`).join('\n');
  const chunks = chunkSpeechText(source, 100);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= 100));
  assert.deepEqual(chunks.join(' ').match(/Item \d+/g), Array.from({ length: 30 }, (_, i) => `Item ${i + 1}`));
});

test('chunk queue preserves sequential order when each utterance completes', async () => {
  const env = setSpeechEnvironment([{ name: 'English India', lang: 'en-IN' }]);
  const text = `${'First section. '.repeat(100)}${'Second section. '.repeat(100)}${'Last section. '.repeat(100)}`;
  await SpeechOutputService.speak('queue-test', text, 'en');
  await new Promise((resolve) => setImmediate(resolve));
  const spoken = [];
  while (env.queued.length) {
    const utterance = env.queued.shift();
    spoken.push(utterance.text);
    utterance.onend?.();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const combined = spoken.join(' ');
  assert.ok(combined.indexOf('First section') < combined.indexOf('Second section'));
  assert.ok(combined.indexOf('Second section') < combined.indexOf('Last section'));
  assert.ok(spoken.length > 1);
  SpeechOutputService.stop();
});

test('Hindi selects a Hindi voice and reports missing Hindi voice without substitution', async () => {
  const hindi = { name: 'Hindi Voice', lang: 'hi-IN' };
  assert.equal(selectBrowserVoice([hindi, { name: 'English', lang: 'en-IN' }], 'hi'), hindi);
  const env = setSpeechEnvironment([{ name: 'English', lang: 'en-IN' }]);
  let error;
  const started = await SpeechOutputService.speak('missing-hi', 'नमस्ते', 'hi', { onError: (message) => { error = message; } });
  assert.equal(started, false);
  assert.match(error, /No compatible Hindi voice is available/i);
  assert.equal(env.queued.length, 0);
});

test('Punjabi selects pa-IN and reports missing Punjabi voice without Hindi fallback', async () => {
  const punjabi = { name: 'Punjabi India', lang: 'pa-IN' };
  assert.equal(selectBrowserVoice([punjabi, { name: 'Hindi', lang: 'hi-IN' }], 'pa'), punjabi);
  assert.equal(selectBrowserVoice([{ name: 'Punjabi Pakistan', lang: 'pa-PK' }], 'pa'), undefined);
  const env = setSpeechEnvironment([{ name: 'Hindi', lang: 'hi-IN' }]);
  let error;
  const started = await SpeechOutputService.speak('missing-pa', 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ', 'pa', { onError: (message) => { error = message; } });
  assert.equal(started, false);
  assert.match(error, /No compatible Punjabi voice is available/i);
  assert.equal(env.queued.length, 0);
});

test('English selects an English voice and speaks with en-IN locale', async () => {
  const english = { name: 'English India', lang: 'en-IN' };
  assert.equal(selectBrowserVoice([english, { name: 'Hindi', lang: 'hi-IN' }], 'en'), english);
  const env = setSpeechEnvironment([english]);
  await SpeechOutputService.speak('english-test', 'A complete answer.', 'en');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.queued[0].lang, 'en-IN');
  SpeechOutputService.stop();
});

test('response language metadata wins over the interface language', () => {
  assert.equal(resolveResponseLanguage('en', 'This is an English answer.'), 'en'); // English interface, English response
  assert.equal(resolveResponseLanguage('hi', 'यह हिंदी में उत्तर है।'), 'hi'); // English interface, Hindi response
  assert.equal(resolveResponseLanguage('pa', 'ਇਹ ਪੰਜਾਬੀ ਵਿੱਚ ਜਵਾਬ ਹੈ।'), 'pa'); // English interface, Punjabi response
  assert.equal(resolveResponseLanguage('en', 'This answer is in English.'), 'en'); // Hindi interface, English response
  assert.equal(resolveResponseLanguage('pa', 'ਇਹ ਪੰਜਾਬੀ ਜਵਾਬ ਹੈ।'), 'pa'); // Hindi interface, Punjabi response
  assert.equal(resolveResponseLanguage(undefined, 'ਇਹ ਪੰਜਾਬੀ ਵਿੱਚ ਦਿੱਤੀ ਜਾਣਕਾਰੀ ਹੈ।'), 'pa');
  assert.equal(resolveResponseLanguage(undefined, 'ਕੁਝ ਗੁਰਮੁਖੀ ਲਿਖਤ'), null); // script alone is insufficient
});

test('Dogri metadata distinguishes it from Hindi; ambiguous Devanagari is refused', () => {
  assert.equal(resolveResponseLanguage('doi', 'यह डोगरी उत्तर है।'), 'doi');
  assert.equal(resolveResponseLanguage(undefined, 'कानूनी जानकारी का विवरण'), null);
  assert.equal(resolveResponseLanguage(undefined, 'तुसां असें कन्नै आस्तै'), 'doi');
  assert.equal(resolveResponseLanguage(undefined, 'कृपया आप यह जानकारी बताएं'), 'hi');
});

test('waits for asynchronously loaded browser voices', async () => {
  const env = setSpeechEnvironment([{ name: 'English', lang: 'en-IN' }]);
  const pending = SpeechOutputService.speak('late-voice', 'नमस्ते', 'hi');
  await new Promise((resolve) => setImmediate(resolve));
  env.setVoices([{ name: 'Hindi India', lang: 'hi-IN' }]);
  assert.equal(await pending, true, `queued: ${env.queued.length}; listeners fired after voice change`);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.queued[0].voice.name, 'Hindi India');
  SpeechOutputService.stop();
});

test('Dogri without an exposed Dogri voice reports unavailable and never uses Hindi', async () => {
  const env = setSpeechEnvironment([{ name: 'Hindi', lang: 'hi-IN' }]);
  let error;
  const started = await SpeechOutputService.speak('dogri-test', 'डोगरी उत्तर', 'doi', { onError: (message) => { error = message; } });
  assert.equal(started, false);
  assert.match(error, /No compatible Dogri voice is available/i);
  assert.equal(env.queued.length, 0);
  assert.equal(SpeechOutputService.getVoiceCapability('doi').hasNativeVoice, false);
});

test('Dogri uses only an explicitly Dogri-compatible browser voice', async () => {
  const dogri = { name: 'Dogri India', lang: 'doi-IN' };
  assert.equal(selectBrowserVoice([dogri, { name: 'Hindi', lang: 'hi-IN' }], 'doi'), dogri);
  const env = setSpeechEnvironment([dogri, { name: 'Hindi', lang: 'hi-IN' }]);
  await SpeechOutputService.speak('dogri-voice', 'डोगरी उत्तर', 'doi');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(env.queued[0].voice, dogri);
  assert.equal(env.queued[0].lang, 'doi-IN');
  SpeechOutputService.stop();
});

test('playback events drive speaking, paused, resumed and completed states', async () => {
  const env = setSpeechEnvironment([{ name: 'English India', lang: 'en-IN' }]);
  const states = [];
  const unsubscribe = SpeechOutputService.subscribe(({ state }) => states.push(state));
  await SpeechOutputService.speak('state-test', 'First sentence.', 'en');
  await new Promise((resolve) => setImmediate(resolve));
  env.queued[0].onstart?.();
  assert.equal(SpeechOutputService.getPlaybackState(), 'speaking');
  await SpeechOutputService.speak('state-test', 'ignored repeated content', 'en');
  assert.equal(SpeechOutputService.getPlaybackState(), 'paused');
  await SpeechOutputService.speak('state-test', 'ignored repeated content', 'en');
  assert.equal(SpeechOutputService.getPlaybackState(), 'speaking');
  env.queued[0].onend?.();
  assert.equal(SpeechOutputService.getPlaybackState(), 'completed');
  assert.ok(states.includes('loading') && states.includes('speaking') && states.includes('paused') && states.includes('completed'));
  unsubscribe();
  SpeechOutputService.stop();
});

test('stop resets playback and switching answers cancels the previous queue', async () => {
  const env = setSpeechEnvironment([{ name: 'English India', lang: 'en-IN' }]);
  await SpeechOutputService.speak('first-answer', 'First sentence. Second sentence.', 'en');
  await new Promise((resolve) => setImmediate(resolve));
  const staleUtterance = env.queued[0];
  await SpeechOutputService.speak('second-answer', 'A different answer.', 'en');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(env.cancelled >= 2);
  assert.equal(SpeechOutputService.getCurrentMessageId(), 'second-answer');
  staleUtterance.onend?.();
  assert.equal(env.queued.length, 1);
  SpeechOutputService.stop();
  assert.ok(env.cancelled > 0);
  assert.equal(SpeechOutputService.getCurrentMessageId(), null);
  assert.equal(SpeechOutputService.getPlaybackState(), 'idle');
});

test('speech synthesis errors end the queue and surface an actionable error', async () => {
  const env = setSpeechEnvironment([{ name: 'Hindi India', lang: 'hi-IN' }]);
  let error;
  await SpeechOutputService.speak('error-test', 'नमस्ते।', 'hi', { onError: (message) => { error = message; } });
  await new Promise((resolve) => setImmediate(resolve));
  env.queued[0].onerror?.({ error: 'network' });
  assert.match(error, /Browser speech playback failed \(network\)/);
  assert.equal(SpeechOutputService.getPlaybackState(), 'error');
});

test('STT locale configuration remains unchanged', () => {
  assert.equal(SUPPORTED_LANGUAGES.en.speechRecognitionCode, 'en-IN');
  assert.equal(SUPPORTED_LANGUAGES.hi.speechRecognitionCode, 'hi-IN');
  assert.equal(SUPPORTED_LANGUAGES.pa.speechRecognitionCode, 'pa-IN');
  assert.equal(SUPPORTED_LANGUAGES.doi.speechRecognitionCode, null);
});
