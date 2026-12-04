export function getSpeechRecognitionErrorMessage(errorCode: string): string | null {
  switch (errorCode) {
    case 'not-allowed':
      return 'Microphone permission was denied. Please allow microphone access in your browser settings or type your question.';
    case 'no-speech':
      return 'No speech detected. Please speak clearly into your microphone or type your question.';
    case 'audio-capture':
      return 'No microphone device was detected or your microphone is in use by another application.';
    case 'network':
      return 'Network connectivity issue during speech recognition. Please check your connection and try again.';
    case 'language-not-supported':
      return 'This browser speech service does not support the selected recognition language. Choose another language or type your question.';
    case 'service-not-allowed':
      return 'The browser speech recognition service is unavailable or blocked. Check browser settings or type your question.';
    case 'aborted':
      return null;
    default:
      return 'Speech recognition encountered an issue. Please try again or type your question.';
  }
}
