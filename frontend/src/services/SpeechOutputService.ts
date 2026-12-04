import type { SupportedLanguageCode } from '../config/languages';
import { chunkSpeechText, markdownToSpeechText, selectBrowserVoice } from './speechTextUtils.ts';

export type PlaybackState = 'idle' | 'loading' | 'speaking' | 'paused' | 'completed' | 'error' | 'stopped';

export interface TTSAudioMeta {
  audioUrl?: string;
  actualLanguage?: string;
  isAlternative?: boolean;
  provider?: string;
  model?: string;
  message?: string;
  durationSeconds?: number;
}

export interface AlternativeOfferInfo {
  messageId: string;
  alternatives: Array<{ code: string; label: string; native_label: string }>;
  notice: string;
}

export interface SpeechOutputCallbacks {
  onStart?: (meta: TTSAudioMeta) => void;
  onEnd?: () => void;
  onError?: (err: any) => void;
  onPause?: () => void;
  onResume?: () => void;
  onLoading?: (isLoading: boolean) => void;
  onAlternativeOffered?: (alternatives: Array<{ code: string; label: string; native_label: string }>, notice: string) => void;
}

export type StateSubscriber = (info: {
  currentMessageId: string | null;
  state: PlaybackState;
  meta: TTSAudioMeta | null;
  error?: string | null;
  alternativeOffer?: AlternativeOfferInfo | null;
}) => void;

const VOICE_LOCALE: Record<SupportedLanguageCode, string> = {
  en: 'en-IN',
  hi: 'hi-IN',
  pa: 'pa-IN',
  doi: 'doi-IN',
};

class SpeechOutputServiceSingleton {
  private currentMessageId: string | null = null;
  private state: PlaybackState = 'idle';
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private callbacks: SpeechOutputCallbacks = {};
  private activeMeta: TTSAudioMeta | null = null;
  private activeAlternativeOffer: AlternativeOfferInfo | null = null;
  private activeError: string | null = null;
  private subscribers = new Set<StateSubscriber>();
  private session = 0;

  public isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  public getPlaybackState(): PlaybackState { return this.state; }
  public getCurrentMessageId(): string | null { return this.currentMessageId; }
  public getActiveMeta(): TTSAudioMeta | null { return this.activeMeta; }
  public getActiveAlternativeOffer(): AlternativeOfferInfo | null { return this.activeAlternativeOffer; }
  public getCurrentUtterance(): SpeechSynthesisUtterance | null { return this.currentUtterance; }

  public subscribe(subscriber: StateSubscriber): () => void {
    this.subscribers.add(subscriber);
    subscriber({ currentMessageId: this.currentMessageId, state: this.state, meta: this.activeMeta, error: this.activeError, alternativeOffer: this.activeAlternativeOffer });
    return () => this.subscribers.delete(subscriber);
  }

  private notify(error?: string | null): void {
    if (error !== undefined) this.activeError = error;
    for (const subscriber of this.subscribers) {
      subscriber({ currentMessageId: this.currentMessageId, state: this.state, meta: this.activeMeta, error: this.activeError, alternativeOffer: this.activeAlternativeOffer });
    }
  }

  public getVoiceCapability(lang: SupportedLanguageCode) {
    if (lang === 'doi') {
      const voice = this.isSupported() ? selectBrowserVoice(window.speechSynthesis.getVoices(), 'doi') : undefined;
      return {
        hasNativeVoice: Boolean(voice),
        voiceName: voice?.name || 'Unavailable',
        isFallback: false,
        requiresCredentialOrAlternative: false,
        fallbackNotice: voice ? undefined : 'No compatible Dogri voice is exposed by this browser. Dogri speech is not available on this device; read the response in Devanagari.',
      };
    }
    return {
      hasNativeVoice: true,
      voiceName: lang === 'pa' ? 'Punjabi browser voice' : lang === 'hi' ? 'Hindi browser voice' : 'English browser voice',
      isFallback: false,
      requiresCredentialOrAlternative: false,
      fallbackNotice: undefined,
    };
  }

  public cleanTextForSpeech(rawText: string): string {
    return markdownToSpeechText(rawText);
  }

  public async speak(
    messageId: string,
    rawText: string,
    lang: SupportedLanguageCode,
    callbacks: SpeechOutputCallbacks = {},
    _alternativeAccepted?: string,
    _bypassCache = false
  ): Promise<boolean> {
    if (this.currentMessageId === messageId) {
      if (this.state === 'speaking') { this.pause(); return true; }
      if (this.state === 'paused') { this.resume(); return true; }
      if (this.state === 'loading') { this.stop(); return true; }
    }

    this.stop();
    const session = this.session;
    this.currentMessageId = messageId;
    this.callbacks = callbacks;
    this.activeError = null;
    this.activeMeta = null;
    this.activeAlternativeOffer = null;

    const cleaned = markdownToSpeechText(rawText);
    if (!cleaned) { this.currentMessageId = null; this.notify(); return false; }
    if (!this.isSupported()) return this.fail('Speech output is not available in this browser.');

    this.state = 'loading';
    this.callbacks.onLoading?.(true);
    this.notify();

    const voice = await this.waitForVoice(lang);
    if (session !== this.session) return false;
    if (!voice) return this.fail(`No compatible ${this.languageName(lang)} voice is available on this device. Install or enable that language's browser voice, then try again.`);

    const chunks = chunkSpeechText(cleaned);
    if (!chunks.length) return this.fail('There is no response text to read.');
    const locale = VOICE_LOCALE[lang];
    const meta: TTSAudioMeta = { actualLanguage: voice.lang, isAlternative: false, provider: 'Browser SpeechSynthesis' };
    this.activeMeta = meta;
    this.callbacks.onLoading?.(false);
    let started = false;

    const speakChunk = (index: number) => {
      if (session !== this.session) return;
      if (index >= chunks.length) {
        this.state = 'completed';
        this.currentUtterance = null;
        this.callbacks.onEnd?.();
        this.notify();
        return;
      }
      try {
        const utterance = new SpeechSynthesisUtterance(chunks[index]);
        utterance.lang = locale;
        utterance.voice = voice;
        // Slightly slower speech improves Hindi/Punjabi intelligibility while
        // leaving the established English and Dogri playback settings intact.
        utterance.rate = lang === 'hi' || lang === 'pa' ? 0.9 : 1;
        if (lang === 'hi' || lang === 'pa') utterance.pitch = 1.0;
        this.currentUtterance = utterance;
        utterance.onstart = () => {
          if (session !== this.session) return;
          this.state = 'speaking';
          if (!started) { started = true; this.callbacks.onStart?.(meta); }
          this.notify();
        };
        utterance.onend = () => speakChunk(index + 1);
        utterance.onerror = (event) => {
          if (session !== this.session || event.error === 'canceled' || event.error === 'interrupted') return;
          if (event.error === 'voice-unavailable' || event.error === 'language-unavailable') {
            this.fail(`No compatible ${this.languageName(lang)} voice is available on this device.`);
            return;
          }
          this.fail(`Browser speech playback failed (${event.error}). Try again or read the response on screen.`);
        };
        window.speechSynthesis.speak(utterance);
      } catch (error) {
        this.fail(`Speech playback could not start: ${error instanceof Error ? error.message : 'unknown browser error'}.`);
      }
    };

    speakChunk(0);
    return true;
  }

  private async waitForVoice(lang: SupportedLanguageCode): Promise<SpeechSynthesisVoice | undefined> {
    const synthesis = window.speechSynthesis;
    let voices = synthesis.getVoices();
    let voice = selectBrowserVoice(voices, lang) as SpeechSynthesisVoice | undefined;
    if (!voice) {
      voices = await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          synthesis.removeEventListener('voiceschanged', onChanged);
          clearTimeout(timer);
          resolve(synthesis.getVoices());
        };
        const onChanged = () => {
          if (selectBrowserVoice(synthesis.getVoices(), lang)) finish();
        };
        const timer = setTimeout(finish, 2000);
        synthesis.addEventListener('voiceschanged', onChanged);
        const available = synthesis.getVoices();
        if (selectBrowserVoice(available, lang)) finish();
      });
      voice = selectBrowserVoice(voices, lang) as SpeechSynthesisVoice | undefined;
    }
    return voice;
  }

  private fail(message: string): false {
    this.state = 'error';
    this.currentUtterance = null;
    this.callbacks.onLoading?.(false);
    this.callbacks.onError?.(message);
    this.notify(message);
    return false;
  }

  private languageName(lang: SupportedLanguageCode): string {
    return lang === 'hi' ? 'Hindi' : lang === 'pa' ? 'Punjabi' : lang === 'doi' ? 'Dogri' : 'English';
  }

  public regenerate(messageId: string, rawText: string, lang: SupportedLanguageCode, alternativeAccepted?: string): Promise<boolean> {
    this.stop();
    return this.speak(messageId, rawText, lang, this.callbacks, alternativeAccepted, true);
  }

  public fallbackBrowserSpeech(messageId: string, text: string, lang: SupportedLanguageCode): boolean {
    void this.speak(messageId, text, lang, this.callbacks);
    return true;
  }

  public pause(): void {
    if (this.state !== 'speaking' || !this.isSupported()) return;
    window.speechSynthesis.pause();
    this.state = 'paused';
    this.callbacks.onPause?.();
    this.notify();
  }

  public resume(): void {
    if (this.state !== 'paused' || !this.isSupported()) return;
    window.speechSynthesis.resume();
    this.state = 'speaking';
    this.callbacks.onResume?.();
    this.notify();
  }

  public stop(): void {
    this.session++;
    if (this.isSupported()) window.speechSynthesis.cancel();
    this.currentUtterance = null;
    this.state = 'stopped';
    this.currentMessageId = null;
    this.activeMeta = null;
    this.activeAlternativeOffer = null;
    this.activeError = null;
    this.callbacks.onLoading?.(false);
    this.notify();
    this.state = 'idle';
  }
}

export const SpeechOutputService = new SpeechOutputServiceSingleton();
export default SpeechOutputService;
