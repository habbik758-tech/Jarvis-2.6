/**
 * J.A.R.V.I.S 2.0 Speech Recognition & Gemini 3.8 TTS Engine
 * - Bulletproof SpeechRecognition session lifecycle (prevents InvalidStateError & stale onend races)
 * - Pitch-preserved HTMLAudioElement + Web Audio API playback for natural 24kHz WAV audio
 * - Honest TTS API error propagation (never masks missing/invalid key with robotic fallback voices)
 */

import { SpeakTagScrubber, openReply } from '../myraa/MyraaFloor';

export interface SpeechRecognitionHandlers {
  onResult: (text: string, isFinal: boolean) => void;
  onError: (error: string) => void;
  onEnd: () => void;
  onStart: () => void;
}

export interface GeneratedTtsMetadata {
  audioUrl: string;
  audioChunkUrls?: string[];
  text: string;
  voiceName: string;
  language: string;
  modelUsed: string;
  mimeType: string;
  latencyMs: number;
  cached: boolean;
  timestamp: string;
}

export interface TtsErrorInfo {
  code: string;
  message: string;
  voiceName: string;
  timestamp: string;
}

function prepareTextForGeminiTts(rawText: string): string {
  const floorOpened = openReply(String(rawText || ''));
  if (floorOpened.verdict === 'quiet') {
    return '';
  }
  const scrubber = new SpeakTagScrubber();
  const unscrubbed = floorOpened.verdict === 'speak' ? floorOpened.text : String(rawText || '');
  const floorClean = `${scrubber.feed(unscrubbed)}${scrubber.flush()}`;

  const cleaned = floorClean
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\bJ\.?\s*A\.?\s*R\.?\s*V\.?\s*I\.?\s*S\.?\b/gi, 'Jarvis')
    .replace(/^[ \t]*>+[ \t]*/gm, '')
    .replace(/[*#_~`•●↳⚡]/g, ' ')
    .replace(/\r?\n+/g, '. ')
    .replace(/\s*\.\s*\.\s*/g, '... ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length <= 600) return cleaned;
  const truncated = cleaned.slice(0, 600);
  const lastPeriod = Math.max(
    truncated.lastIndexOf('. '),
    truncated.lastIndexOf('। '),
    truncated.lastIndexOf('! '),
    truncated.lastIndexOf('? ')
  );
  return lastPeriod > 160 ? truncated.slice(0, lastPeriod + 1).trim() : truncated.trim();
}

function stripTtsMarkupForPlainSpeech(preparedText: string): string {
  return preparedText
    .replace(/\[[^\]]+\](?=\s|$)/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\|([^|]+)\|/g, '$1')
    .replace(/[\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

class JarvisSpeechEngine {
  private SpeechRecognitionCtor: any = null;
  private recognition: any = null;
  private isListening: boolean = false;
  private recognitionSessionId: number = 0;

  private synth: SpeechSynthesis | null = null;
  private femaleVoice: SpeechSynthesisVoice | null = null;
  private currentLanguage: 'Hinglish' | 'Hindi' | 'English' = 'Hinglish';

  // Unlocked Web Audio API & Persistent HTMLAudioElement for Android/Mobile Autoplay
  private audioContext: AudioContext | null = null;
  private activeBufferSource: AudioBufferSourceNode | null = null;
  private sharedAudio: HTMLAudioElement | null = null;
  private audioUnlocked: boolean = false;

  // Gemini TTS Audio Playback State
  private currentAudio: HTMLAudioElement | null = null;
  private abortController: AbortController | null = null;
  private playbackSessionId: number = 0;
  private speakingState: boolean = false;
  private clientAudioCache: Map<string, GeneratedTtsMetadata> = new Map();
  private lastGeneratedAudio: GeneratedTtsMetadata | null = null;
  private lastTtsError: TtsErrorInfo | null = null;
  private listeners: Set<(meta: GeneratedTtsMetadata | null) => void> = new Set();
  private errorListeners: Set<(err: TtsErrorInfo | null) => void> = new Set();

  constructor() {
    if (typeof window !== 'undefined') {
      this.SpeechRecognitionCtor =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;

      if ('speechSynthesis' in window) {
        this.synth = window.speechSynthesis;
        this.loadFemaleVoice();
        if (window.speechSynthesis.onvoiceschanged !== undefined) {
          window.speechSynthesis.onvoiceschanged = () => this.loadFemaleVoice();
        }
      }

      // Create persistent audio element and unlock audio playback on first user interaction
      try {
        this.sharedAudio = new Audio();
        this.sharedAudio.preload = 'auto';
      } catch (_e) {
        // ignore
      }

      const unlockHandler = () => {
        this.unlockAudio();
      };

      window.addEventListener('pointerdown', unlockHandler, { passive: true });
      window.addEventListener('touchstart', unlockHandler, { passive: true });
      window.addEventListener('click', unlockHandler, { passive: true });
      window.addEventListener('keydown', unlockHandler, { passive: true });
    }
  }

  public unlockAudio() {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx && !this.audioContext) {
        this.audioContext = new AudioCtx();
      }
      if (this.audioContext && this.audioContext.state === 'suspended') {
        this.audioContext.resume().catch(() => {});
      }

      if (!this.audioUnlocked && this.sharedAudio) {
        // Play a tiny silent WAV once during user gesture to permanently unlock HTMLAudioElement on Android/iOS
        this.sharedAudio.src =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        this.sharedAudio.volume = 0.01;
        const p = this.sharedAudio.play();
        if (p !== undefined) {
          p.then(() => {
            if (this.sharedAudio) {
              this.sharedAudio.pause();
              this.sharedAudio.currentTime = 0;
              this.sharedAudio.volume = 1.0;
            }
            this.audioUnlocked = true;
          }).catch(() => {});
        }
      }
    } catch (_e) {
      // ignore
    }
  }

  private findBrowserVoice(gender: 'female' | 'male' = 'female'): SpeechSynthesisVoice | null {
    if (!this.synth) return null;
    const voices = this.synth.getVoices();
    if (!voices || voices.length === 0) return null;

    const regional = voices.filter(
      (v) =>
        v.lang.includes('hi') ||
        v.lang.includes('IN') ||
        v.lang.includes('en-IN') ||
        v.lang.includes('en-GB') ||
        v.lang.includes('en-US')
    );
    const pool = regional.length > 0 ? regional : voices;

    if (gender === 'male') {
      const maleKeywords = ['male', 'madhur', 'prabhat', 'rishi', 'hemant', 'daniel', 'david', 'mark', 'alex', 'george'];
      const maleMatch = pool.find((v) =>
        maleKeywords.some((kw) => v.name.toLowerCase().includes(kw))
      );
      if (maleMatch) return maleMatch;
    } else {
      const femaleKeywords = ['female', 'swara', 'neerja', 'heera', 'veena', 'lekha', 'kalpana', 'google हिन्दी', 'google hindi', 'samantha', 'zira'];
      const femaleMatch = pool.find((v) =>
        femaleKeywords.some((kw) => v.name.toLowerCase().includes(kw))
      );
      if (femaleMatch) return femaleMatch;
    }

    const hiOrInVoice = pool.find((v) => v.lang.includes('hi') || v.lang.includes('IN'));
    return hiOrInVoice || pool[0] || voices[0] || null;
  }

  private loadFemaleVoice() {
    this.femaleVoice = this.findBrowserVoice('female');
  }

  public subscribeAudioUpdates(cb: (meta: GeneratedTtsMetadata | null) => void): () => void {
    this.listeners.add(cb);
    if (this.lastGeneratedAudio) {
      cb(this.lastGeneratedAudio);
    }
    return () => {
      this.listeners.delete(cb);
    };
  }

  public subscribeTtsErrors(cb: (err: TtsErrorInfo | null) => void): () => void {
    this.errorListeners.add(cb);
    cb(this.lastTtsError);
    return () => {
      this.errorListeners.delete(cb);
    };
  }

  private notifyListeners(meta: GeneratedTtsMetadata | null) {
    this.lastGeneratedAudio = meta;
    this.listeners.forEach((cb) => cb(meta));
  }

  private notifyErrorListeners(err: TtsErrorInfo | null) {
    this.lastTtsError = err;
    this.errorListeners.forEach((cb) => cb(err));
  }

  public getLastGeneratedAudio(): GeneratedTtsMetadata | null {
    return this.lastGeneratedAudio;
  }

  public getLastTtsError(): TtsErrorInfo | null {
    return this.lastTtsError;
  }

  public clearTtsError() {
    this.notifyErrorListeners(null);
  }

  public getAvailableVoices(): SpeechSynthesisVoice[] {
    if (!this.synth) return [];
    return this.synth.getVoices();
  }

  public setVoice(voice: SpeechSynthesisVoice) {
    this.femaleVoice = voice;
  }

  public setLanguage(lang: 'Hinglish' | 'Hindi' | 'English') {
    this.currentLanguage = lang;
  }

  private setCachedAudio(key: string, metadata: GeneratedTtsMetadata) {
    if (this.clientAudioCache.has(key)) {
      this.clientAudioCache.delete(key);
    }
    while (this.clientAudioCache.size >= 25) {
      const oldestKey = this.clientAudioCache.keys().next().value;
      if (!oldestKey) break;
      const evicted = this.clientAudioCache.get(oldestKey);
      this.clientAudioCache.delete(oldestKey);
      if (evicted) {
        const urlsToRevoke = new Set<string>([
          evicted.audioUrl,
          ...(Array.isArray(evicted.audioChunkUrls) ? evicted.audioChunkUrls : []),
        ]);
        const activeUrls = new Set<string>(
          this.lastGeneratedAudio
            ? [
                this.lastGeneratedAudio.audioUrl,
                ...(Array.isArray(this.lastGeneratedAudio.audioChunkUrls)
                  ? this.lastGeneratedAudio.audioChunkUrls
                  : []),
              ]
            : []
        );
        for (const url of urlsToRevoke) {
          if (url && url.startsWith('blob:') && !activeUrls.has(url)) {
            try {
              URL.revokeObjectURL(url);
            } catch {
              // ignore revoke error
            }
          }
        }
      }
    }
    this.clientAudioCache.set(key, metadata);
  }

  private detachAndStopCurrentRecognition() {
    if (this.recognition) {
      const oldRec = this.recognition;
      this.recognition = null;
      try {
        oldRec.onstart = null;
        oldRec.onresult = null;
        oldRec.onerror = null;
        oldRec.onend = null;
        oldRec.abort();
      } catch (_e) {
        try {
          oldRec.stop();
        } catch (_e2) {
          // ignore
        }
      }
    }
    this.isListening = false;
  }

  public startListening(handlers: SpeechRecognitionHandlers) {
    this.unlockAudio();

    if (!this.SpeechRecognitionCtor) {
      handlers.onError(
        'Speech recognition is not supported in this browser. Please use text typing.'
      );
      return;
    }

    // Increment session ID and cleanly dispose any previous recognition instance
    const sessionId = ++this.recognitionSessionId;
    this.detachAndStopCurrentRecognition();

    const rec = new this.SpeechRecognitionCtor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = this.currentLanguage === 'English' ? 'en-IN' : 'hi-IN';

    this.recognition = rec;

    rec.onstart = () => {
      if (sessionId !== this.recognitionSessionId) return;
      this.isListening = true;
      handlers.onStart();
    };

    rec.onresult = (event: any) => {
      if (sessionId !== this.recognitionSessionId) return;
      let interim = '';
      let final = '';

      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          final += event.results[i][0].transcript;
        } else {
          interim += event.results[i][0].transcript;
        }
      }

      const text = (final || interim).trim();
      if (text) {
        handlers.onResult(text, Boolean(final));
      }
    };

    rec.onerror = (event: any) => {
      if (sessionId !== this.recognitionSessionId) return;
      const errCode = String(event?.error || 'Recognition error');
      this.isListening = false;

      // Ignore harmless 'aborted' or 'no-speech' errors so they trigger normal onEnd recovery
      if (errCode === 'aborted' || errCode === 'no-speech') {
        handlers.onEnd();
        return;
      }

      handlers.onError(errCode);
    };

    rec.onend = () => {
      if (sessionId !== this.recognitionSessionId) return;
      this.isListening = false;
      handlers.onEnd();
    };

    try {
      rec.start();
    } catch (err: any) {
      if (sessionId !== this.recognitionSessionId) return;
      this.isListening = false;
      handlers.onError(err?.message || 'Could not start microphone');
    }
  }

  public stopListening() {
    this.recognitionSessionId++;
    this.detachAndStopCurrentRecognition();
  }

  private base64ToUint8Array(base64Audio: string): Uint8Array {
    const binaryString = window.atob(base64Audio);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
  }

  private base64ToAudioBlobUrl(base64Audio: string, mimeType = 'audio/wav'): string {
    const bytes = this.base64ToUint8Array(base64Audio);
    const blob = new Blob([bytes as unknown as BlobPart], { type: mimeType });
    return URL.createObjectURL(blob);
  }

  /**
   * Plays one or more audio chunks naturally.
   * Uses HTMLAudioElement with preservesPitch=true for single clips or rate!=1.0 (avoiding AudioBufferSourceNode pitch-shift distortion),
   * and Web Audio API gapless stitching only when stitching multiple chunks at 1.0x natural rate.
   */
  private async playChunksSeamlessly(
    chunkUrls: string[],
    playbackRate: number,
    playId: number,
    options: {
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (errMsg?: string) => void;
    }
  ): Promise<boolean> {
    if (chunkUrls.length === 0) return false;

    const isNaturalRate = Math.abs(playbackRate - 1.0) <= 0.001;

    // Strategy A: Gapless Web Audio stitching ONLY for multi-chunk output at 1.0x natural pitch
    if (chunkUrls.length > 1 && isNaturalRate) {
      try {
        const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
        if (AudioCtx && !this.audioContext) {
          this.audioContext = new AudioCtx();
        }
        if (this.audioContext) {
          if (this.audioContext.state === 'suspended') {
            await this.audioContext.resume();
          }

          const decodedBuffers: AudioBuffer[] = [];
          for (const url of chunkUrls) {
            if (playId !== this.playbackSessionId) return true;
            const resp = await fetch(url);
            const arrBuf = await resp.arrayBuffer();
            const audioBuf = await this.audioContext.decodeAudioData(arrBuf.slice(0));
            decodedBuffers.push(audioBuf);
          }

          if (playId !== this.playbackSessionId) return true;

          if (decodedBuffers.length > 0) {
            const sampleRate = decodedBuffers[0].sampleRate;
            const numChannels = decodedBuffers[0].numberOfChannels;
            const totalLength = decodedBuffers.reduce((acc, b) => acc + b.length, 0);

            const combinedBuffer = this.audioContext.createBuffer(
              numChannels,
              totalLength,
              sampleRate
            );

            for (let ch = 0; ch < numChannels; ch++) {
              const channelData = combinedBuffer.getChannelData(ch);
              let offset = 0;
              for (const b of decodedBuffers) {
                const srcCh = ch < b.numberOfChannels ? ch : 0;
                channelData.set(b.getChannelData(srcCh), offset);
                offset += b.length;
              }
            }

            return await new Promise<boolean>((resolve) => {
              if (!this.audioContext || playId !== this.playbackSessionId) {
                resolve(true);
                return;
              }

              const source = this.audioContext.createBufferSource();
              source.buffer = combinedBuffer;
              source.playbackRate.value = 1.0;
              source.connect(this.audioContext.destination);
              this.activeBufferSource = source;

              this.speakingState = true;
              options.onStart?.();

              source.onended = () => {
                if (this.activeBufferSource === source) {
                  this.activeBufferSource = null;
                }
                if (playId === this.playbackSessionId) {
                  this.speakingState = false;
                  options.onEnd?.();
                }
                resolve(true);
              };

              source.start(0);
            });
          }
        }
      } catch (_webAudioErr) {
        // Fall through to Strategy B (HTMLAudioElement)
      }
    }

    // Strategy B: Sequential HTMLAudioElement playback with true pitch preservation (preservesPitch = true)
    try {
      const audio = this.sharedAudio || new Audio();
      this.currentAudio = audio;
      audio.volume = 1.0;

      let started = false;
      for (let i = 0; i < chunkUrls.length; i++) {
        if (playId !== this.playbackSessionId) return true;
        const url = chunkUrls[i];

        const chunkPlayed = await new Promise<boolean>((resolve) => {
          if (playId !== this.playbackSessionId) {
            resolve(true);
            return;
          }

          audio.src = url;
          audio.playbackRate = playbackRate;
          (audio as any).preservesPitch = true;
          (audio as any).mozPreservesPitch = true;
          (audio as any).webkitPreservesPitch = true;

          audio.onplay = () => {
            if (!started) {
              started = true;
              this.speakingState = true;
              options.onStart?.();
            }
          };

          audio.onended = () => {
            resolve(true);
          };

          audio.onerror = () => {
            resolve(false);
          };

          audio.play().catch(() => {
            resolve(false);
          });
        });

        if (!chunkPlayed) {
          return false;
        }
      }

      if (playId === this.playbackSessionId) {
        this.currentAudio = null;
        this.speakingState = false;
        options.onEnd?.();
      }
      return true;
    } catch (_htmlAudioErr) {
      return false;
    }
  }

  /**
   * Speaks text using Google Gemini 3.8 TTS with the chosen AI voice & optional Voice Design style.
   * Propagates API/configuration errors honestly so robotic fallbacks never masquerade as Gemini voices.
   */
  public async speak(
    text: string,
    options: {
      pitch?: number;
      rate?: number;
      language?: 'Hinglish' | 'Hindi' | 'English';
      voiceName?: string;
      voiceStyle?: string;
      voiceGender?: 'female' | 'male';
      emotion?: string;
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (errMsg?: string) => void;
    } = {}
  ): Promise<GeneratedTtsMetadata | null> {
    this.unlockAudio();
    this.stopSpeaking();

    const ttsText = prepareTextForGeminiTts(text);
    const plainText = stripTtsMarkupForPlainSpeech(ttsText);
    if (!plainText) {
      options.onEnd?.();
      return null;
    }

    const lang = options.language || this.currentLanguage || 'Hinglish';
    const voiceName = (options.voiceName || 'Kore').trim() || 'Kore';
    const voiceStyle = (options.voiceStyle || '').trim();
    const emotion = (options.emotion || '').trim();
    const voiceGender: 'female' | 'male' =
      options.voiceGender === 'male'
        ? 'male'
        : options.voiceGender === 'female'
        ? 'female'
        : ['Charon', 'Fenrir', 'Puck'].includes(voiceName)
        ? 'male'
        : 'female';
    const cacheKey = `${voiceName}:${voiceGender}:${lang}:${emotion}:${voiceStyle.slice(0, 80)}:${ttsText}`;
    const playId = ++this.playbackSessionId;

    this.speakingState = true;
    const abortController = new AbortController();
    this.abortController = abortController;

    const startTime = performance.now();

    try {
      let metadata: GeneratedTtsMetadata;

      if (this.clientAudioCache.has(cacheKey)) {
        const cached = this.clientAudioCache.get(cacheKey)!;
        metadata = {
          ...cached,
          cached: true,
          latencyMs: Math.round(performance.now() - startTime),
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        };
      } else {
        const response = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: ttsText,
            language: lang,
            voiceName,
            voiceStyle,
            voiceGender,
            ...(emotion ? { emotion } : {}),
          }),
          signal: abortController.signal,
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.audioBase64) {
          const errMessage =
            String(data?.error || '').trim() ||
            `Gemini TTS unavailable (HTTP ${response.status}).`;
          const errCode = String(data?.code || 'gemini_tts_failed');
          const shouldFallbackToBrowser =
            Boolean(data?.fallbackToBrowserVoice) ||
            errCode === 'gemini_billing_required' ||
            errCode === 'gemini_daily_quota' ||
            errCode === 'gemini_rate_limit';
          this.notifyErrorListeners({
            code: errCode,
            message: errMessage,
            voiceName: data?.voiceName || voiceName,
            timestamp: new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            }),
          });
          if (shouldFallbackToBrowser) {
            this.fallbackBrowserSpeak(plainText, lang, { ...options, voiceGender });
            return null;
          }
          this.speakingState = false;
          options.onError?.(errMessage);
          return null;
        }

        const mimeType = data.mimeType || 'audio/wav';
        const audioUrl = this.base64ToAudioBlobUrl(data.audioBase64, mimeType);
        const rawChunks: string[] =
          Array.isArray(data.audioChunks) && data.audioChunks.length > 0
            ? data.audioChunks
            : [data.audioBase64];
        const audioChunkUrls = rawChunks.map((chunkB64) =>
          this.base64ToAudioBlobUrl(chunkB64, mimeType)
        );
        const latencyMs = Math.round(performance.now() - startTime);

        metadata = {
          audioUrl,
          audioChunkUrls,
          text: plainText,
          voiceName: data.voiceName || voiceName,
          language: lang,
          modelUsed: data.modelUsed || 'gemini-3.8-flash-lite-tts',
          mimeType,
          latencyMs,
          cached: Boolean(data.cached),
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        };

        if (metadata.modelUsed.startsWith('gemini-')) {
          this.setCachedAudio(cacheKey, metadata);
        }
      }

      if (abortController.signal.aborted || playId !== this.playbackSessionId) {
        this.speakingState = false;
        return metadata;
      }

      this.notifyErrorListeners(null);
      this.notifyListeners(metadata);

      const playbackRate = options.rate ? Math.max(0.85, Math.min(1.25, options.rate)) : 1.0;
      const chunkUrls =
        metadata.audioChunkUrls && metadata.audioChunkUrls.length > 0
          ? metadata.audioChunkUrls
          : [metadata.audioUrl];

      const played = await this.playChunksSeamlessly(
        chunkUrls,
        playbackRate,
        playId,
        options
      );

      if (!played && playId === this.playbackSessionId) {
        this.speakingState = false;
        const playErr = 'Browser blocked or failed to play the generated WAV audio.';
        this.notifyErrorListeners({
          code: 'audio_playback_failed',
          message: playErr,
          voiceName: metadata.voiceName,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        });
        options.onError?.(playErr);
      }

      return metadata;
    } catch (err: any) {
      if (err?.name === 'AbortError' || playId !== this.playbackSessionId) {
        this.speakingState = false;
        return null;
      }

      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
      if (isOffline) {
        this.notifyErrorListeners({
          code: 'offline_fallback',
          message: 'Device is offline; using local browser voice until internet reconnects.',
          voiceName,
          timestamp: new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        });
        this.fallbackBrowserSpeak(plainText, lang, { ...options, voiceGender });
        return null;
      }

      const errMsg = String(err?.message || 'Unable to reach TTS server.');
      this.notifyErrorListeners({
        code: 'tts_network_error',
        message: errMsg,
        voiceName,
        timestamp: new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      });
      this.speakingState = false;
      options.onError?.(errMsg);
      return null;
    }
  }

  private fallbackBrowserSpeak(
    cleanText: string,
    lang: 'Hinglish' | 'Hindi' | 'English',
    options: {
      pitch?: number;
      rate?: number;
      voiceGender?: 'female' | 'male';
      onStart?: () => void;
      onEnd?: () => void;
      onError?: (errMsg?: string) => void;
    }
  ) {
    if (!this.synth) {
      this.speakingState = false;
      options.onEnd?.();
      return;
    }

    const browserVoice = this.findBrowserVoice(options.voiceGender || 'female');

    try {
      if (this.synth.speaking || this.synth.pending) {
        this.synth.cancel();
      }
      this.synth.resume();
    } catch (_e) {
      // ignore
    }

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = lang === 'English' ? 'en-IN' : 'hi-IN';
    if (browserVoice) {
      utterance.voice = browserVoice;
    }
    utterance.pitch = options.pitch ?? 1.0;
    utterance.rate = options.rate ?? 1.0;

    utterance.onstart = () => {
      this.speakingState = true;
      options.onStart?.();
    };
    utterance.onend = () => {
      this.speakingState = false;
      options.onEnd?.();
    };
    utterance.onerror = () => {
      this.speakingState = false;
      options.onEnd?.();
    };

    try {
      this.synth.speak(utterance);
    } catch (_e) {
      this.speakingState = false;
      options.onEnd?.();
    }
  }

  public stopSpeaking() {
    this.playbackSessionId++;

    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch (_e) {
        // ignore
      }
      this.abortController = null;
    }

    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.onended = null;
        this.activeBufferSource.stop(0);
        this.activeBufferSource.disconnect();
      } catch (_e) {
        // ignore
      }
      this.activeBufferSource = null;
    }

    if (this.currentAudio) {
      try {
        this.currentAudio.onended = null;
        this.currentAudio.onerror = null;
        this.currentAudio.pause();
        this.currentAudio.currentTime = 0;
      } catch (_e) {
        // ignore
      }
      this.currentAudio = null;
    }

    if (this.sharedAudio) {
      try {
        this.sharedAudio.onended = null;
        this.sharedAudio.onerror = null;
        this.sharedAudio.pause();
      } catch (_e) {
        // ignore
      }
    }

    if (this.synth) {
      try {
        if (this.synth.speaking || this.synth.pending) {
          this.synth.cancel();
        }
      } catch (_e) {
        // ignore
      }
    }

    this.speakingState = false;
  }

  public isSpeaking(): boolean {
    return this.speakingState || Boolean(this.synth && this.synth.speaking);
  }
}

export const speechEngine = new JarvisSpeechEngine();
