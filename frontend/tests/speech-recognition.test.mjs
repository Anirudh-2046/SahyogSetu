import test from 'node:test';
import assert from 'node:assert/strict';
import { SUPPORTED_LANGUAGES } from '../src/config/languages.ts';
import { getSpeechRecognitionErrorMessage } from '../src/services/speechRecognitionUtils.ts';

test('recognition locale metadata preserves English and Hindi and the existing Punjabi locale', () => {
  assert.deepEqual(Object.keys(SUPPORTED_LANGUAGES).sort(), ['doi', 'en', 'hi', 'pa']);
  assert.equal(SUPPORTED_LANGUAGES.en.speechRecognitionCode, 'en-IN');
  assert.equal(SUPPORTED_LANGUAGES.hi.speechRecognitionCode, 'hi-IN');
  assert.equal(SUPPORTED_LANGUAGES.pa.speechRecognitionCode, 'pa-IN');
});

test('Dogri stays unavailable instead of falling back to another locale', () => {
  assert.equal(SUPPORTED_LANGUAGES.doi.speechRecognitionCode, null);
  assert.equal(SUPPORTED_LANGUAGES.doi.fallbackLanguage, null);
  assert.equal(SUPPORTED_LANGUAGES.doi.capabilities.speechInput, false);
  assert.equal(SUPPORTED_LANGUAGES.doi.capabilities.speechOutput, false);
  assert.match(SUPPORTED_LANGUAGES.doi.capabilityNotice.en, /voice recognition is unavailable/i);
});

test('the four active languages retain their required scripts and voice/text capabilities', () => {
  assert.equal(SUPPORTED_LANGUAGES.en.script, 'Latin');
  assert.equal(SUPPORTED_LANGUAGES.hi.script, 'Devanagari');
  assert.equal(SUPPORTED_LANGUAGES.pa.script, 'Gurmukhi');
  assert.equal(SUPPORTED_LANGUAGES.doi.script, 'Devanagari');
  for (const code of ['en', 'hi', 'pa']) {
    assert.equal(SUPPORTED_LANGUAGES[code].capabilities.textQuery, true);
    assert.equal(SUPPORTED_LANGUAGES[code].capabilities.speechInput, true);
  }
  assert.equal(SUPPORTED_LANGUAGES.doi.capabilities.textQuery, true);
});

test('recognition errors have distinct actionable messages', () => {
  for (const code of ['language-not-supported', 'network', 'no-speech', 'not-allowed', 'audio-capture', 'service-not-allowed']) {
    assert.ok(getSpeechRecognitionErrorMessage(code), `${code} should have a user message`);
  }
  assert.match(getSpeechRecognitionErrorMessage('language-not-supported'), /selected recognition language/i);
  assert.match(getSpeechRecognitionErrorMessage('network'), /network connectivity/i);
  assert.match(getSpeechRecognitionErrorMessage('no-speech'), /no speech detected/i);
  assert.match(getSpeechRecognitionErrorMessage('not-allowed'), /permission was denied/i);
  assert.equal(getSpeechRecognitionErrorMessage('aborted'), null);
  assert.match(getSpeechRecognitionErrorMessage('unexpected-error'), /try again or type/i);
});
