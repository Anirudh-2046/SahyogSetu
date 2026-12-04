/** Convert Markdown response text into readable speech without dropping content. */
export function markdownToSpeechText(markdown: string): string {
  const text = (markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/~~~[^\n]*\n([\s\S]*?)~~~/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, '')
    .replace(/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/\*\*(.*?)\*\*|__(.*?)__/gs, '$1$2')
    .replace(/\*(.*?)\*|_(.*?)_/gs, '$1$2')
    .replace(/~~(.*?)~~/gs, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\\([*_#>`~[\]()-])/g, '$1');

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Split into ordered, sentence-aware chunks below browser utterance size limits. */
export function chunkSpeechText(text: string, maxLength = 1800): string[] {
  const normalized = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('. ')
    .replace(/([.!?।॥])\s*\./g, '$1')
    .replace(/:\s*\./g, ':')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return [];

  const sentences = normalized.match(/[^.!?।॥]+[.!?।॥]*|[.!?।॥]+/g) || [normalized];
  const chunks: string[] = [];
  let current = '';

  const pushWords = (sentence: string) => {
    let part = '';
    for (const word of sentence.split(' ')) {
      if (!word) continue;
      const next = part ? `${part} ${word}` : word;
      if (next.length > maxLength && part) {
        chunks.push(part);
        part = word;
      } else {
        part = next;
      }
    }
    if (part) current = part;
  };

  for (const sentence of sentences) {
    const cleanSentence = sentence.trim();
    if (!cleanSentence) continue;
    const next = current ? `${current} ${cleanSentence}` : cleanSentence;
    if (next.length <= maxLength) {
      current = next;
      continue;
    }
    if (current) chunks.push(current);
    current = '';
    if (cleanSentence.length > maxLength) pushWords(cleanSentence);
    else current = cleanSentence;
  }

  if (current) chunks.push(current);
  return chunks;
}

export function selectBrowserVoice(
  voices: readonly Pick<SpeechSynthesisVoice, 'lang' | 'name'>[],
  language: 'en' | 'hi' | 'pa' | 'doi'
): Pick<SpeechSynthesisVoice, 'lang' | 'name'> | undefined {
  const normalized = (voice: Pick<SpeechSynthesisVoice, 'lang'>) => voice.lang.toLowerCase().replace('_', '-');
  const candidates = voices.filter((voice) => {
    const locale = normalized(voice);
    if (language === 'pa') return locale === 'pa-in' || locale === 'pa';
    if (language === 'doi') return locale === 'doi' || locale.startsWith('doi-');
    return locale === `${language}-in` || locale.startsWith(`${language}-`) || locale === language;
  });
  const exactLocale = `${language}-in`;
  return candidates.find((voice) => normalized(voice) === exactLocale) || candidates[0];
}

const DOGRI_MARKERS = new Set(['आस्तै', 'तुसां', 'तुसें', 'असें', 'कन्नै', 'कन्ने', 'मिगी', 'कित्थै', 'जेहड़ा', 'ओह्', 'थुआढ़े', 'थुआढ़ा']);
const HINDI_MARKERS = new Set(['है', 'हैं', 'था', 'थी', 'थे', 'का', 'की', 'के', 'और', 'में', 'से', 'लिए', 'करें', 'आप', 'यह', 'क्या', 'नहीं', 'होगा', 'किस', 'कहाँ', 'कहां', 'कृपया']);
const ENGLISH_MARKERS = new Set(['the', 'is', 'are', 'was', 'were', 'and', 'or', 'of', 'to', 'for', 'with', 'this', 'that', 'you', 'your', 'can', 'should', 'must', 'what', 'how', 'when', 'where', 'from', 'in', 'on']);
const PUNJABI_MARKERS = new Set(['ਹੈ', 'ਹਨ', 'ਦੇ', 'ਦੀ', 'ਦਾ', 'ਕਿ', 'ਨੂੰ', 'ਤੋਂ', 'ਵਿੱਚ', 'ਅਤੇ', 'ਲਈ', 'ਕਰੋ', 'ਤੁਸੀਂ', 'ਕੀ', 'ਨਹੀਂ', 'ਹੋਵੇਗਾ']);

/** Prefer explicit response metadata; only infer when the text has strong evidence. */
export function resolveResponseLanguage(
  responseLanguage: unknown,
  text: string
): 'en' | 'hi' | 'pa' | 'doi' | null {
  if (typeof responseLanguage === 'string') {
    const metadataCode = responseLanguage.trim().toLowerCase().split(/[-_]/)[0];
    if (metadataCode === 'en' || metadataCode === 'hi' || metadataCode === 'pa' || metadataCode === 'doi') {
      return metadataCode;
    }
  }

  const devanagariCount = (text.match(/[\u0900-\u097f]/g) || []).length;
  const gurmukhiCount = (text.match(/[\u0a00-\u0a7f]/g) || []).length;
  const latinCount = (text.match(/[a-z]/gi) || []).length;
  const words = text.toLowerCase().match(/[\p{L}\p{M}]+/gu) || [];
  const uniqueWords = new Set(words);
  if (gurmukhiCount > 0 && gurmukhiCount >= devanagariCount) {
    const punjabiScore = [...uniqueWords].filter((word) => PUNJABI_MARKERS.has(word)).length;
    return punjabiScore >= 2 ? 'pa' : null;
  }
  if (devanagariCount > 0 && devanagariCount >= latinCount) {
    const dogriScore = [...uniqueWords].filter((word) => DOGRI_MARKERS.has(word)).length;
    const hindiScore = [...uniqueWords].filter((word) => HINDI_MARKERS.has(word)).length;
    if (dogriScore >= 2 && dogriScore >= hindiScore + 2) return 'doi';
    if (hindiScore >= 2 && hindiScore >= dogriScore + 2) return 'hi';
    return null;
  }

  if (latinCount > 0 && latinCount > devanagariCount && latinCount > gurmukhiCount) {
    const englishScore = [...uniqueWords].filter((word) => ENGLISH_MARKERS.has(word)).length;
    if (englishScore >= 4) return 'en';
  }
  return null;
}
