import { useEffect, useRef, useState } from 'react';

/**
 * Minimal typings for the Web Speech API, which TypeScript's DOM lib still does not ship.
 */
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

function speechRecognition(): SpeechRecognitionLike | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Ctor) return null;
  const rec = new Ctor();
  // en-IN so Hinglish food words ("paneer", "biryani", "theek hai") transcribe sensibly.
  rec.lang = 'en-IN';
  rec.continuous = false;
  rec.interimResults = false;
  return rec;
}

const SUGGESTIONS = [
  'Something spicy under Rs 300, in 30 minutes',
  'A light Jain lunch',
  'Chicken biryani for two',
  'My usual please',
  'Track my order',
];

export function Composer({
  onSend,
  busy,
  showSuggestions,
}: {
  /** `viaVoice` tells the app to read the reply back aloud. */
  onSend: (text: string, viaVoice: boolean) => void;
  busy: boolean;
  showSuggestions: boolean;
}) {
  const [text, setText] = useState('');
  const [listening, setListening] = useState(false);
  const recognition = useRef<SpeechRecognitionLike | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    recognition.current = speechRecognition();
    return () => recognition.current?.stop();
  }, []);

  // Grow the textarea with its content, up to the CSS max-height.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 110)}px`;
  }, [text]);

  const submit = (value: string, viaVoice = false) => {
    const trimmed = value.trim();
    if (!trimmed || busy) return;
    setText('');
    onSend(trimmed, viaVoice);
  };

  const toggleVoice = () => {
    const rec = recognition.current;
    if (!rec) return;
    if (listening) {
      rec.stop();
      setListening(false);
      return;
    }
    rec.onresult = (event) => {
      const said = Array.from({ length: event.results.length }, (_, i) => event.results[i][0].transcript)
        .join(' ')
        .trim();
      if (said) submit(said, true);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.start();
    setListening(true);
  };

  return (
    <>
      {showSuggestions && (
        <div className="suggestions">
          {SUGGESTIONS.map((s) => (
            <button key={s} className="suggestion" onClick={() => submit(s)} disabled={busy}>
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="composer">
        {recognition.current && (
          <button
            className={`icon-btn ${listening ? 'is-live' : ''}`}
            onClick={toggleVoice}
            aria-label={listening ? 'Stop listening' : 'Order by voice'}
            title={listening ? 'Listening...' : 'Order by voice'}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Z" />
              <path d="M5 11a7 7 0 0 0 6 6.92V21H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2h-2v-3.08A7 7 0 0 0 19 11a1 1 0 1 0-2 0 5 5 0 0 1-10 0 1 1 0 1 0-2 0Z" />
            </svg>
          </button>
        )}

        <textarea
          ref={area}
          rows={1}
          value={text}
          placeholder={listening ? 'Listening...' : 'What are you in the mood for?'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit(text);
            }
          }}
        />

        <button className="send" onClick={() => submit(text)} disabled={busy || !text.trim()} aria-label="Send">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
            <path d="M3.4 20.4 21 12 3.4 3.6 3 10.2l12 1.8-12 1.8z" />
          </svg>
        </button>
      </div>
    </>
  );
}
