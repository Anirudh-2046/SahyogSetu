import test from 'node:test';
import assert from 'node:assert/strict';
import { SpeechOutputService } from '../src/services/SpeechOutputService.ts';
import { resolveResponseLanguage } from '../src/services/speechTextUtils.ts';

class FakeUtterance {
  constructor(text) { this.text = text; }
}

function setSpeechEnvironment(voices) {
  const queued = [];
  const listeners = new Set();
  let availableVoices = voices;
  globalThis.SpeechSynthesisUtterance = FakeUtterance;
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => availableVoices,
      speak: (utterance) => queued.push(utterance),
      cancel: () => { queued.length = 0; },
      pause() {},
      resume() {},
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
    },
  };
  return queued;
}

test('Hindi response metadata selects hi-IN and keeps Devanagari at a measured pace', async () => {
  const hindiVoice = { name: 'Google हिन्दी', lang: 'hi-IN' };
  const queued = setSpeechEnvironment([hindiVoice]);
  const response = 'नमस्ते। **कानूनी जानकारी**\n\n1. आवेदन जमा करें।';
  assert.equal(resolveResponseLanguage('hi', response), 'hi');
  assert.equal(await SpeechOutputService.speak('hindi-quality', response, 'hi'), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(queued.length, 1);
  assert.equal(queued[0].lang, 'hi-IN');
  assert.equal(queued[0].voice, hindiVoice);
  assert.equal(queued[0].rate, 0.9);
  assert.equal(queued[0].pitch, 1.0);
  assert.match(queued[0].text, /नमस्ते/);
  assert.match(queued[0].text, /कानूनी जानकारी/);
  assert.match(queued[0].text, /आवेदन जमा करें/);
  SpeechOutputService.stop();
});

test('Punjabi response metadata selects pa-IN and never substitutes a Hindi voice', async () => {
  const punjabiVoice = { name: 'Punjabi India', lang: 'pa-IN' };
  const queued = setSpeechEnvironment([punjabiVoice]);
  const response = 'ਸਤ ਸ੍ਰੀ ਅਕਾਲ। **ਜਾਣਕਾਰੀ**\n\n1. ਅਰਜ਼ੀ ਜਮ੍ਹਾਂ ਕਰੋ।';
  assert.equal(resolveResponseLanguage('pa', response), 'pa');
  assert.equal(await SpeechOutputService.speak('punjabi-quality', response, 'pa'), true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(queued.length, 1);
  assert.equal(queued[0].lang, 'pa-IN');
  assert.equal(queued[0].voice, punjabiVoice);
  assert.equal(queued[0].rate, 0.9);
  assert.equal(queued[0].pitch, 1.0);
  assert.match(queued[0].text, /ਸਤ ਸ੍ਰੀ ਅਕਾਲ/);
  SpeechOutputService.stop();

  const hindiOnlyQueue = setSpeechEnvironment([{ name: 'Hindi', lang: 'hi-IN' }]);
  let reportedError;
  const started = await SpeechOutputService.speak('punjabi-no-fallback', response, 'pa', {
    onError: (message) => { reportedError = message; },
  });
  assert.equal(started, false);
  assert.match(reportedError, /No compatible Punjabi voice is available/i);
  assert.equal(hindiOnlyQueue.length, 0);
  SpeechOutputService.stop();
});
