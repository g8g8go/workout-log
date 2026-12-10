// Speech-to-text behind a tiny adapter interface so an on-device engine
// (e.g. a WASM Whisper build) can replace the browser's later:
//
//   adapter = { name, available(): bool, start({onPartial, onFinal, onEnd, onError}), stop() }
//
// Register a replacement with registerSpeechAdapter(adapter); the first
// available adapter wins.

const adapters = [];
export function registerSpeechAdapter(a, { first = false } = {}) { first ? adapters.unshift(a) : adapters.push(a); }
export function speechAdapter() { return adapters.find(a => { try { return a.available(); } catch { return false; } }) || null; }

// Web Speech API (Safari, Chrome, Edge). Safari can run on-device; Chrome sends audio to Google.
registerSpeechAdapter({
  name: 'web-speech',
  rec: null,
  available() { return !!(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition); },
  start({ onPartial, onFinal, onEnd, onError }) {
    const R = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
    const rec = new R();
    rec.lang = navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = ev => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) finalText += (finalText ? ' ' : '') + r[0].transcript.trim();
        else interim += r[0].transcript;
      }
      onPartial && onPartial((finalText + ' ' + interim).trim());
    };
    rec.onerror = ev => onError && onError(ev.error || 'speech-error');
    rec.onend = () => { this.rec = null; onFinal && onFinal(finalText.trim()); onEnd && onEnd(); };
    this.rec = rec;
    rec.start();
  },
  stop() { if (this.rec) this.rec.stop(); },
});
