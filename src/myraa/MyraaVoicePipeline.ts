/**
 * MyraaVoicePipeline — Mapped from Stonic `pipeline.py` (Full Voice Session Pipeline & Lifecycle)
 *
 * Orchestrates the end-to-end voice session graph:
 *   mic (echo cancelled) -> STT (Live SeamlessGeminiSTT or Push-To-Talk ClipSTT)
 *     -> UserTurnAggregator (Silero VAD + Smart Turn / Timeout / PTT + Empty-Turn recovery)
 *     -> Brain (MyraaAgentService + MyraaAgentEngine when usesAgent, OR conversational LLM plan)
 *     -> TTS (CloudSpeech / LiveSpeech / ExpressiveSpeech with 8s first-audio patience)
 *     -> speaker (WebRTC / Android AudioTrack)
 *
 * Includes:
 *   - Pipeline builders (`buildSttConfig`, `buildClipSttConfig`, `buildSpeakerConfig`, `buildTtsConfig`,
 *     `buildUserTurnConfig`, `buildScreenTools`, `buildAgentConfig`, `buildLlmPlan`).
 *   - Active session registry & control actions (`MyraaVoiceSessionManager`):
 *       * `configReceived()` + monotonic startup / first-audio timeline metrics
 *       * `resolveTool(callId, payload)` routing tool callbacks to active bridge
 *       * `interruptWork()` ("Stop" button without dropping voice connection)
 *       * `compactNow()` (session conversation summary when idle)
 *       * `awarenessCue(text)` (proactive speech trigger)
 *       * `manualTurn(state, audio?, sampleRate?)` + `bufferedAudioFrames()` (20ms PCM16 push-to-talk chunks)
 *       * `endAllSessions(reason)` (single active mic / session enforcement)
 *   - Connect-race failsafe (`CONNECT_GRACE_SECS = 2.0`, `CONNECT_WATCH_SECS = 30.0`) recovering missed
 *     transport `connected` events, and job/reminder-aware idle timeout protection.
 */

import {
  MyraaAgentEngine,
  type MyraaAgentConfig,
  type MyraaAppTool,
  type MyraaModelTransport,
  type MyraaSafetyReviewer,
} from './MyraaAgentEngine';
import {
  DEFAULT_EMPTY_TURN_CUE,
  MyraaAgentService,
  type MyraaAgentBrain,
  type MyraaContextSignals,
  type MyraaContextStore,
  type MyraaFloorController,
  type MyraaHostEmitter,
  type MyraaPipelineFrame,
  type MyraaPipelineOutputSink,
} from './MyraaAgentService';
import { createAimerFromSettings } from './MyraaAimer';
import {
  MyraaAppChannel,
  MyraaBridge,
  type MyraaChannelSink,
  type MyraaToolResultPayload,
} from './MyraaBridge';
import {
  ClipSTTService,
  CloudClipTranscriber,
  DirectClipTranscriber,
  type ClipTranscriber,
  type ClipTurnListener,
} from './MyraaClipEars';
import {
  SeamlessGeminiSTTService,
  type LiveSttConnector,
} from './MyraaEars';
import {
  describe as describePipelineError,
  type ErrorCategory,
  type ErrorPart,
} from './MyraaErrors';
import {
  AUDIO_IN_SAMPLE_RATE,
  AUDIO_OUT_SAMPLE_RATE,
  ConfigError,
  MyraaConfigStore,
  MyraaSettings,
  agentSystemPrompt,
  agentThinking,
  agentTools,
  claudeExtra,
  claudeThinking,
  conversationPrompt,
  geminiThinking,
  groqReasoning,
  hintPhrases,
  isOpeningCue,
  missingKeys,
  openingCue,
  openrouterReasoning,
} from './MyraaConfig';
import { Floor } from './MyraaFloor';
import { MyraaHands, type MyraaHandsDriver } from './MyraaHands';
import { MyraaScreenAutomation, type MyraaHandsController } from './MyraaScreenAutomation';

import { SCHEDULE_TOOLS } from './MyraaSchedules';

export { AUDIO_IN_SAMPLE_RATE, AUDIO_OUT_SAMPLE_RATE, SCHEDULE_TOOLS };
export const FIRST_AUDIO_PATIENCE_SECS = 8.0;
export const MAX_BUFFERED_AUDIO_BYTES = AUDIO_IN_SAMPLE_RATE * 2 * 20; // ~20s PCM16 mono
export const AUDIO_CHUNK_SECS = 0.02; // 20 ms chunks
export const CONNECT_GRACE_SECS = 2.0;
export const CONNECT_WATCH_SECS = 30.0;
export const EMPTY_TURN_MAX_RECOVERIES = 2;

// ── Pipeline Stage Configurations ────────────────────────────────────────────

export interface SttPipelineConfig {
  mode: 'live' | 'clip';
  model: string;
  cloud: boolean;
  apiKeyOrToken: string;
  cloudUrl?: string;
  languages: string[];
  adaptationPhrases: string[];
  gate?: {
    enabled: boolean;
    confidence: number;
    minVolume: number;
    startSecs: number;
    hangoverSecs: number;
    prerollSecs: number;
  };
  clipTimeoutSecs?: number;
}

export interface SpeakerPipelineConfig {
  engine: 'cloud' | 'live' | 'expressive';
  voice: string;
  model: string;
  stopFrameTimeoutSecs: number;
  style: string;
  chunkMinChars: number;
  chunkNextMinChars: number;
  chunkMaxHoldSecs: number;
  cloudUrl?: string;
  cloudToken?: string;
  primaryKey?: string;
  backupKey?: string;
}

export interface UserTurnPipelineConfig {
  vad: {
    confidence: number;
    startSecs: number;
    stopSecs: number;
  };
  mode: 'ptt' | 'smart_turn' | 'timeout';
  startStrategies: string[];
  stopStrategy: 'PushToTalkStopStrategy' | 'StonicTurnStopStrategy' | 'SpeechTimeoutUserTurnStopStrategy';
  smartTurnMaxWaitSecs?: number;
  finishedWaitSecs?: number;
  speechTimeoutSecs?: number;
  emptyTurn: {
    interruptedPrompt: string | null;
    maxConsecutiveRecoveries: number;
  };
}

export interface ConversationalLlmPlan {
  kind: 'conversational';
  provider: string;
  model: string;
  systemInstruction: string;
  apiKeyOrToken: string;
  baseUrl?: string;
  maxTokens?: number;
  enablePromptCaching?: boolean;
  thinking?: Record<string, unknown> | null;
  reasoningEffort?: string | null;
  extra?: Record<string, unknown>;
}

export interface AgentLlmPlan {
  kind: 'agent';
  agentConfig: MyraaAgentConfig;
  authHeaders: Record<string, string>;
}

export type LlmPipelinePlan = AgentLlmPlan | ConversationalLlmPlan;

export function buildSttConfig(settings: MyraaSettings): SttPipelineConfig {
  const ears = settings.ears;
  return {
    mode: 'live',
    model: ears.model,
    cloud: settings.isCloud,
    apiKeyOrToken: settings.isCloud ? settings.cloud.token : settings.keys.gemini,
    cloudUrl: settings.isCloud ? settings.cloud.url : undefined,
    languages: [...ears.languages],
    adaptationPhrases: hintPhrases(settings),
    gate: {
      enabled: Boolean(ears.gate),
      confidence: Number(ears.gateConfidence),
      minVolume: Number(ears.gateMinVolume),
      startSecs: Number(ears.gateStartSecs),
      hangoverSecs: Number(ears.gateHangoverSecs),
      prerollSecs: Number(ears.gatePrerollSecs),
    },
  };
}

export function buildClipSttConfig(settings: MyraaSettings): SttPipelineConfig {
  const ears = settings.ears;
  return {
    mode: 'clip',
    model: ears.clipModel,
    cloud: settings.isCloud,
    apiKeyOrToken: settings.isCloud ? settings.cloud.token : settings.keys.gemini,
    cloudUrl: settings.isCloud ? settings.cloud.url : undefined,
    languages: [...ears.clipLanguages],
    adaptationPhrases: hintPhrases(settings),
    clipTimeoutSecs: ears.clipTimeoutSecs,
  };
}

export function buildSpeakerConfig(settings: MyraaSettings): SpeakerPipelineConfig {
  const voice = settings.voice;
  const engine: SpeakerPipelineConfig['engine'] = settings.isCloud
    ? 'cloud'
    : settings.voiceEngine === 'live'
      ? 'live'
      : 'expressive';
  return {
    engine,
    voice: settings.voiceName,
    model: settings.voiceModel,
    stopFrameTimeoutSecs: FIRST_AUDIO_PATIENCE_SECS,
    style: voice.style,
    chunkMinChars: voice.chunkMinChars,
    chunkNextMinChars: voice.chunkNextMinChars,
    chunkMaxHoldSecs: voice.chunkMaxHoldSecs,
    cloudUrl: settings.isCloud ? settings.cloud.url : undefined,
    cloudToken: settings.isCloud ? settings.cloud.token : undefined,
    primaryKey: settings.isCloud ? undefined : settings.keys.gemini,
    backupKey: settings.isCloud ? undefined : settings.keys.gemini_backup,
  };
}

export function buildUserTurnConfig(settings: MyraaSettings): UserTurnPipelineConfig {
  const turn = settings.turn;
  const emptyTurn = settings.usesAgent
    ? { interruptedPrompt: DEFAULT_EMPTY_TURN_CUE, maxConsecutiveRecoveries: EMPTY_TURN_MAX_RECOVERIES }
    : { interruptedPrompt: null, maxConsecutiveRecoveries: 0 };

  if (settings.pushToTalk) {
    return {
      vad: {
        confidence: turn.vadConfidence,
        startSecs: turn.vadStartSecs,
        stopSecs: turn.vadStopSecs,
      },
      mode: 'ptt',
      startStrategies: ['ExternalUserTurnStartStrategy(enable_interruptions=true)'],
      stopStrategy: 'PushToTalkStopStrategy',
      emptyTurn,
    };
  }

  if (turn.smartTurn) {
    return {
      vad: {
        confidence: turn.vadConfidence,
        startSecs: turn.vadStartSecs,
        stopSecs: turn.vadStopSecs,
      },
      mode: 'smart_turn',
      startStrategies: ['VADUserTurnStartStrategy', 'TranscriptionUserTurnStartStrategy(use_interim=false)'],
      stopStrategy: 'StonicTurnStopStrategy',
      smartTurnMaxWaitSecs: turn.smartTurnMaxWaitSecs,
      finishedWaitSecs: turn.finishedWaitSecs,
      emptyTurn,
    };
  }

  return {
    vad: {
      confidence: turn.vadConfidence,
      startSecs: turn.vadStartSecs,
      stopSecs: turn.vadStopSecs,
    },
    mode: 'timeout',
    startStrategies: ['VADUserTurnStartStrategy', 'TranscriptionUserTurnStartStrategy(use_interim=false)'],
    stopStrategy: 'SpeechTimeoutUserTurnStopStrategy',
    speechTimeoutSecs: turn.speechTimeoutSecs,
    emptyTurn,
  };
}

export function buildScreenTools(
  settings: MyraaSettings,
  options: {
    hands?: MyraaHandsController;
    driver?: MyraaHandsDriver;
    fetchFn?: typeof fetch;
    emit?: (event: 'screen', fields: Record<string, unknown>) => void;
  } = {}
): MyraaScreenAutomation | null {
  if (!settings.usesScreen) return null;
  const aim = settings.screenPointing;
  if (aim === 'off') return null;

  const limits = settings.screenLimits;
  const hands = options.hands ?? new MyraaHands({ driver: options.driver });
  const aimer = settings.screenAim === 'uitars' ? createAimerFromSettings(settings, options.fetchFn) : null;

  return new MyraaScreenAutomation({
    aim,
    hands,
    limits: {
      maxDim: limits.maxDim,
      aimMaxDim: limits.aimMaxDim,
      jpegQuality: limits.jpegQuality,
      settleMs: limits.settleMs,
      betweenMs: limits.betweenMs,
      holdAfterMs: limits.holdAfterMs,
    },
    aimer,
    maxSteps: settings.agentLimits.maxSteps,
    emit: options.emit,
  });
}

export function agentAuthHeaders(settings: MyraaSettings): Record<string, string> {
  if (settings.isCloud) {
    return {
      'x-api-key': settings.cloud.token,
      'x-stonic-purpose': settings.cloud.purpose,
      'x-gateway-url': settings.cloud.url,
    };
  }
  const provider = settings.brain.provider;
  if (provider === 'openrouter') {
    return {
      Authorization: `Bearer ${settings.keys.openrouter}`,
      'x-provider': 'openrouter',
    };
  }
  if (provider === 'gemini') {
    return {
      'x-gemini-relay-model': settings.brain.model,
      'x-gemini-relay-thinking': settings.brain.thinking,
      'x-api-key': settings.keys.gemini,
    };
  }
  return {
    'x-api-key': settings.keys.anthropic,
  };
}

export function buildAgentConfig(
  settings: MyraaSettings,
  options: {
    resume?: boolean;
    cwd?: string;
    voice?: boolean;
    persist?: boolean;
    host?: MyraaHostEmitter;
  } = {}
): MyraaAgentConfig {
  const brain = settings.brain;
  const resume = Boolean(settings.agent.session) && Boolean(options.resume);
  const tools = agentTools(settings).map<MyraaAppTool>((t) => ({
    name: t.name,
    description: t.description,
    schema: t.schema,
  }));
  const builtinTools = [
    ...settings.agentLimits.tools,
    ...SCHEDULE_TOOLS.filter((name) => !settings.agentLimits.tools.includes(name)),
  ];

  return {
    model: brain.model,
    systemPrompt: agentSystemPrompt(settings, { withHistory: !resume }),
    freshSystemPrompt: resume ? agentSystemPrompt(settings) : null,
    cwd: options.cwd,
    effort: brain.thinking,
    thinking: agentThinking(brain.model, brain.thinking),
    builtinTools,
    appTools: tools,
    maxTurns: settings.agentLimits.maxSteps,
    floor: settings.usesFloor,
    sessionId: settings.agent.session,
    resume,
    memoryDir: settings.agent.memoryDir,
    life: (settings.life as unknown as MyraaAgentConfig['life']) ?? null,
    skillsPlugin: settings.skills.on ? settings.skills.plugin : '',
    skills: settings.skills.qualified,
    voice: options.voice ?? true,
    persist: options.persist ?? true,
    voiceGender: settings.character.gender,
    voiceScript: settings.voice.script,
  };
}

export function buildLlmPlan(
  settings: MyraaSettings,
  options: { resume?: boolean; cwd?: string } = {}
): LlmPipelinePlan {
  if (settings.usesAgent) {
    return {
      kind: 'agent',
      agentConfig: buildAgentConfig(settings, options),
      authHeaders: agentAuthHeaders(settings),
    };
  }

  const prompt = conversationPrompt(settings);
  if (settings.isCloud) {
    const cloud = settings.cloud;
    return {
      kind: 'conversational',
      provider: 'openai-cloud',
      model: cloud.brainModel,
      systemInstruction: prompt,
      apiKeyOrToken: cloud.token,
      baseUrl: `${cloud.url}/v1`,
      reasoningEffort: cloud.reasoning || null,
      extra: { extra_body: { stonic_purpose: cloud.purpose } },
    };
  }

  const brain = settings.brain;
  const key = settings.keys.forBrain(brain.provider);
  if (brain.provider === 'anthropic') {
    return {
      kind: 'conversational',
      provider: 'anthropic',
      model: brain.model,
      systemInstruction: prompt,
      apiKeyOrToken: key,
      maxTokens: settings.limits.maxTokens,
      enablePromptCaching: settings.limits.promptCaching,
      thinking: claudeThinking(brain.model, brain.thinking),
      extra: claudeExtra(brain.model, brain.thinking),
    };
  }

  if (brain.provider === 'gemini') {
    return {
      kind: 'conversational',
      provider: 'gemini',
      model: brain.model,
      systemInstruction: prompt,
      apiKeyOrToken: key,
      maxTokens: settings.limits.maxTokens,
      thinking: geminiThinking(brain.model, brain.thinking),
    };
  }

  if (brain.provider === 'openrouter') {
    return {
      kind: 'conversational',
      provider: 'openrouter',
      model: brain.model,
      systemInstruction: prompt,
      apiKeyOrToken: key,
      extra: { extra_body: { reasoning: openrouterReasoning(brain.thinking) } },
    };
  }

  return {
    kind: 'conversational',
    provider: 'groq',
    model: brain.model,
    systemInstruction: prompt,
    apiKeyOrToken: key,
    reasoningEffort: groqReasoning(brain.model, brain.thinking),
  };
}

// ── Push-to-Talk Audio Framing ───────────────────────────────────────────────

export interface InputAudioRawFrame {
  type: 'input_audio_raw';
  audio: Uint8Array;
  sampleRate: number;
  numChannels: 1;
}

export type PipelineControlFrame =
  | InputAudioRawFrame
  | { type: 'vad_user_started_speaking'; startSecs?: number }
  | { type: 'vad_user_stopped_speaking' }
  | { type: 'proposed_user_started_speaking' }
  | { type: 'proposed_user_stopped_speaking' }
  | { type: 'llm_messages_append'; messages: Array<{ role: 'user' | 'assistant'; content: string }>; runLlm: boolean }
  | { type: 'llm_run' }
  | { type: 'server_message'; data: Record<string, unknown> };

export function bufferedAudioFrames(audio: Uint8Array, sampleRate: number): InputAudioRawFrame[] {
  if (!audio || audio.length === 0 || sampleRate <= 0) {
    return [];
  }
  const usableTotal = Math.min(audio.length, MAX_BUFFERED_AUDIO_BYTES);
  const clamped = audio.subarray(0, usableTotal - (usableTotal % 2));
  const step = Math.max(2, Math.trunc(sampleRate * AUDIO_CHUNK_SECS) * 2);
  const frames: InputAudioRawFrame[] = [];
  for (let start = 0; start + 1 < clamped.length; start += step) {
    let chunk = clamped.subarray(start, Math.min(start + step, clamped.length));
    if (chunk.length % 2 === 1) {
      chunk = chunk.subarray(0, chunk.length - 1);
    }
    if (chunk.length > 0) {
      frames.push({
        type: 'input_audio_raw',
        audio: chunk,
        sampleRate,
        numChannels: 1,
      });
    }
  }
  return frames;
}

// ── Session Transport & Runtime Interfaces ───────────────────────────────────

export interface MyraaVoiceConnection {
  isConnected(): boolean;
  connect(): Promise<void> | void;
  disconnect(): Promise<void> | void;
}

export interface MyraaPipelineWorker {
  readonly audioInSampleRate: number;
  readonly audioOutSampleRate: number;
  readonly idleTimeoutSecs: number | null;
  queueFrame(frame: PipelineControlFrame): Promise<void> | void;
  queueFrames(frames: PipelineControlFrame[]): Promise<void> | void;
  cancel(reason?: string): Promise<void> | void;
}

export interface MyraaSessionRunHooks {
  onClientConnected(): Promise<void>;
  onClientDisconnected(): Promise<void>;
  onLatencyMeasured(seconds: number): Promise<void>;
  onPipelineError(error: {
    code?: string;
    part?: string;
    detail: string;
    category?: ErrorCategory | string | null;
  }): Promise<void>;
  onIdleTimeout(): Promise<void>;
  onBotStartedSpeaking(): Promise<void>;
}

export interface MyraaVoiceSessionRuntime {
  sessionId: number;
  settings: MyraaSettings;
  stt: SttPipelineConfig;
  speaker: SpeakerPipelineConfig;
  userTurn: UserTurnPipelineConfig;
  llmPlan: LlmPipelinePlan;
  screen: MyraaScreenAutomation | null;
  channel: MyraaAppChannel;
  bridge: MyraaBridge | null;
  clipEars: ClipSTTService | null;
  liveEars: SeamlessGeminiSTTService | null;
  context: Array<{ role: 'user' | 'assistant'; content: string }>;
  agentService: MyraaAgentService | null;
  worker: MyraaPipelineWorker;
}

export interface MyraaSessionStateSnapshot {
  id: number;
  seconds: number;
  turns: number;
  last_latency_ms: number | null;
  last_error: Record<string, unknown> | null;
  [key: string]: unknown;
}

export interface MyraaPipelineManagerOptions {
  configStore: MyraaConfigStore;
  channelSinkFactory?: (sessionId: number) => MyraaChannelSink | null;
  clipTranscriberFactory?: (settings: MyraaSettings) => ClipTranscriber;
  clipTurnListenerFactory?: (sessionId: number) => ClipTurnListener | null;
  liveSttConnectorFactory?: (settings: MyraaSettings) => LiveSttConnector;
  transport?: MyraaModelTransport;
  handsDriver?: MyraaHandsDriver;
  safety?: MyraaSafetyReviewer | null;
  floorFactory?: (settings: MyraaSettings) => MyraaFloorController | null;
  readSignals?: () => Promise<MyraaContextSignals | null>;
  hasSavedSession?: (sessionId: string) => boolean;
  nowMs?: () => number;
  nowMonoMs?: () => number;
  connectGraceMs?: number;
  connectWatchMs?: number;
  connectPollMs?: number;
}

class InMemoryContextStore implements MyraaContextStore {
  constructor(private readonly messages: Array<{ role: 'user' | 'assistant'; content: string }>) {}
  getMessages() {
    return this.messages;
  }
}

export interface ActiveVoiceSession {
  readonly id: number;
  readonly settings: MyraaSettings;
  readonly startedAtMs: number;
  readonly startedMonoMs: number;
  readonly configMonoMs: number | null;
  connectedAtMs: number | null;
  turns: number;
  lastLatencyMs: number | null;
  lastError: Record<string, unknown> | null;
  worker: MyraaPipelineWorker | null;
  bridge: MyraaBridge | null;
  screen: MyraaScreenAutomation | null;
  agentService: MyraaAgentService | null;
  publicSnapshot(): MyraaSessionStateSnapshot;
}

// ── Pipeline Session Manager ─────────────────────────────────────────────────

export class MyraaVoiceSessionManager {
  private readonly _configStore: MyraaConfigStore;
  private readonly _options: MyraaPipelineManagerOptions;
  private readonly _sessions = new Map<number, ActiveVoiceSession>();
  private _nextId = 0;
  private _configReceivedMonoMs: number | null = null;

  constructor(options: MyraaPipelineManagerOptions) {
    this._configStore = options.configStore;
    this._options = options;
  }

  private _nowMs(): number {
    return this._options.nowMs ? this._options.nowMs() : Date.now();
  }

  private _nowMonoMs(): number {
    if (this._options.nowMonoMs) return this._options.nowMonoMs();
    return typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  configReceived(): void {
    this._configReceivedMonoMs = this._nowMonoMs();
  }

  activeSessions(): ActiveVoiceSession[] {
    return Array.from(this._sessions.values());
  }

  resolveTool(callId: string, payload: MyraaToolResultPayload): boolean {
    for (const session of this._sessions.values()) {
      if (session.bridge && session.bridge.resolve(callId, payload)) {
        return true;
      }
    }
    return false;
  }

  async interruptWork(): Promise<boolean> {
    let stopped = false;
    for (const session of this._sessions.values()) {
      const brain = session.agentService?.brain;
      if (brain && brain.working) {
        await brain.interrupt();
        stopped = true;
      }
    }
    return stopped;
  }

  async compactNow(): Promise<boolean> {
    for (const session of this._sessions.values()) {
      const brain = session.agentService?.brain as (MyraaAgentBrain & { compactNow?: () => Promise<boolean> }) | undefined;
      if (brain && typeof brain.compactNow === 'function') {
        return brain.compactNow();
      }
    }
    return false;
  }

  async awarenessCue(text: string): Promise<boolean> {
    for (const session of this._sessions.values()) {
      if (session.agentService) {
        return session.agentService.awarenessCue(text);
      }
      if (session.worker) {
        await session.worker.queueFrames([
          { type: 'llm_messages_append', messages: [{ role: 'user', content: text }], runLlm: true },
        ]);
        return true;
      }
    }
    return false;
  }

  async manualTurn(
    state: 'start' | 'end',
    audio: Uint8Array = new Uint8Array(0),
    sampleRate = AUDIO_IN_SAMPLE_RATE
  ): Promise<boolean> {
    let delivered = false;
    for (const session of this._sessions.values()) {
      const worker = session.worker;
      if (!worker) continue;
      const frames: PipelineControlFrame[] = [];
      if (state === 'start') {
        if (session.settings.pushToTalk) {
          frames.push({ type: 'proposed_user_started_speaking' });
        }
        frames.push(...bufferedAudioFrames(audio, sampleRate));
      } else if (state === 'end' && session.settings.pushToTalk) {
        frames.push({ type: 'proposed_user_stopped_speaking' });
      }
      if (frames.length > 0) {
        await worker.queueFrames(frames);
        delivered = true;
      }
    }
    return delivered;
  }

  async endAllSessions(reason = 'new session requested'): Promise<void> {
    for (const session of this._sessions.values()) {
      if (session.worker) {
        await session.worker.cancel(reason);
      }
    }
  }

  /**
   * Builds and supervises one live session across setup, client connect, connect-race recovery,
   * idle/job awareness, and guaranteed teardown.
   */
  async runSession(
    connection: MyraaVoiceConnection,
    runner: (
      runtime: MyraaVoiceSessionRuntime,
      hooks: MyraaSessionRunHooks
    ) => Promise<void>
  ): Promise<{ started: boolean; reason?: string; sessionId?: number }> {
    let settings: MyraaSettings;
    try {
      settings = this._configStore.loadSettings();
    } catch (err) {
      await connection.disconnect();
      return { started: false, reason: err instanceof ConfigError ? err.code : 'no_config' };
    }

    const missing = missingKeys(settings);
    if (missing.length > 0) {
      await connection.disconnect();
      return { started: false, reason: `missing_keys:${missing.join(',')}` };
    }

    const sessionId = ++this._nextId;
    const startedAtMs = this._nowMs();
    const startedMonoMs = this._nowMonoMs();
    const configMonoMs = this._configReceivedMonoMs;
    const nowMs = () => this._nowMs();

    const channel = new MyraaAppChannel();
    const customSink = this._options.channelSinkFactory ? this._options.channelSinkFactory(sessionId) : null;
    if (customSink) {
      channel.attach(customSink);
    }
    const bridge =
      settings.usesAgent && settings.agent.tools.length > 0
        ? new MyraaBridge(channel, { timeoutMs: settings.agentLimits.toolTimeoutSecs * 1000 })
        : null;

    const resume = Boolean(
      settings.agent.session && this._options.hasSavedSession?.(settings.agent.session)
    );
    const stt = settings.clipEars ? buildClipSttConfig(settings) : buildSttConfig(settings);
    const speaker = buildSpeakerConfig(settings);
    const userTurn = buildUserTurnConfig(settings);
    const llmPlan = buildLlmPlan(settings, { resume });
    const screen = buildScreenTools(settings, { driver: this._options.handsDriver });
    const context: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    const contextStore = new InMemoryContextStore(context);

    let agentService: MyraaAgentService | null = null;
    if (llmPlan.kind === 'agent' && this._options.transport) {
      const transport = this._options.transport;
      const safety = this._options.safety;
      const floor = settings.usesFloor
        ? this._options.floorFactory
          ? this._options.floorFactory(settings)
          : new Floor(settings.floorLimits)
        : null;
      const outputSink: MyraaPipelineOutputSink = {
        onReplyText: async (text) => {
          await channel.send({ type: 'stonic-text', text });
        },
      };
      agentService = new MyraaAgentService({
        channel,
        bridge,
        floor,
        outputSink,
        readSignals: this._options.readSignals,
        isOpeningCue,
        brainFactory: (listener) =>
          new MyraaAgentEngine(llmPlan.agentConfig, {
            listener,
            transport,
            screen,
            safety,
          }),
      });
      agentService.watchContext(contextStore);
    }

    let clipEars: ClipSTTService | null = null;
    if (settings.clipEars) {
      const transcriber = this._options.clipTranscriberFactory
        ? this._options.clipTranscriberFactory(settings)
        : settings.isCloud
          ? new CloudClipTranscriber({
              url: settings.cloud.url,
              token: settings.cloud.token,
              timeoutSecs: settings.ears.clipTimeoutSecs,
            })
          : new DirectClipTranscriber({
              apiKey: settings.keys.gemini,
              model: settings.ears.clipModel,
              languages: settings.ears.clipLanguages,
              timeoutSecs: settings.ears.clipTimeoutSecs,
            });
      const turnListener = this._options.clipTurnListenerFactory
        ? this._options.clipTurnListenerFactory(sessionId)
        : null;
      clipEars = new ClipSTTService({
        transcriber,
        vocabulary: stt.adaptationPhrases,
        turnListener,
        timeoutSecs: settings.ears.clipTimeoutSecs,
        notify: async (data) => {
          await channel.send(data);
        },
        onTranscription: async (frame) => {
          context.push({ role: 'user', content: frame.text });
          await channel.send({ type: 'stonic-transcript', text: frame.text });
          if (agentService) {
            await agentService.processFrame({ type: 'llm_context', context: contextStore });
          }
        },
        onError: async (detail) => {
          await hooks.onPipelineError({ code: 'clip_stt', part: 'ears', detail });
          await worker.cancel(detail);
        },
      });
    }

    let liveEars: SeamlessGeminiSTTService | null = null;
    if (!settings.clipEars && this._options.liveSttConnectorFactory) {
      liveEars = new SeamlessGeminiSTTService({
        connectLine: this._options.liveSttConnectorFactory(settings),
        cloud: settings.isCloud,
        sampleRate: AUDIO_IN_SAMPLE_RATE,
        gate: stt.gate,
        onFinal: async (text) => {
          context.push({ role: 'user', content: text });
          await channel.send({ type: 'stonic-transcript', text });
          if (agentService) {
            await agentService.processFrame({ type: 'llm_context', context: contextStore });
          }
        },
        onError: async ({ message }) => {
          await hooks.onPipelineError({ code: 'live_stt', part: 'ears', detail: message });
          await worker.cancel(message);
        },
      });
    }

    const queuedFrames: PipelineControlFrame[] = [];
    let cancelledReason: string | null = null;
    let firstAudioLogged = false;

    const worker: MyraaPipelineWorker = {
      audioInSampleRate: AUDIO_IN_SAMPLE_RATE,
      audioOutSampleRate: AUDIO_OUT_SAMPLE_RATE,
      idleTimeoutSecs: settings.clipEars ? null : settings.session.idleTimeoutSecs || null,
      async queueFrame(frame) {
        queuedFrames.push(frame);
        if (
          clipEars &&
          (frame.type === 'proposed_user_started_speaking' ||
            frame.type === 'proposed_user_stopped_speaking' ||
            frame.type === 'input_audio_raw')
        ) {
          clipEars.processFrame(frame);
        } else if (
          liveEars &&
          (frame.type === 'vad_user_started_speaking' ||
            frame.type === 'vad_user_stopped_speaking' ||
            frame.type === 'input_audio_raw')
        ) {
          await liveEars.processFrame(frame);
        } else if (frame.type === 'server_message') {
          await channel.send(frame.data);
        } else if (agentService && (frame.type === 'llm_run' || frame.type === 'llm_messages_append')) {
          if (frame.type === 'llm_messages_append') {
            for (const m of frame.messages) {
              context.push(m);
            }
          }
          await agentService.processFrame({ type: 'llm_context', context: contextStore });
        }
      },
      async queueFrames(frames) {
        for (const frame of frames) {
          await worker.queueFrame(frame);
        }
      },
      async cancel(reason) {
        cancelledReason = reason || 'cancelled';
        if (clipEars) {
          await clipEars.cancel();
        }
        if (liveEars) {
          await liveEars.disconnect();
        }
        if (agentService) {
          await agentService.cancel();
        }
      },
    };

    if (!customSink) {
      channel.attach((data) => {
        queuedFrames.push({ type: 'server_message', data });
      });
    }

    const sessionState: ActiveVoiceSession = {
      id: sessionId,
      settings,
      startedAtMs,
      startedMonoMs,
      configMonoMs,
      connectedAtMs: null,
      turns: 0,
      lastLatencyMs: null,
      lastError: null,
      worker,
      bridge,
      screen,
      agentService,
      publicSnapshot() {
        return {
          id: sessionId,
          seconds: Math.round((nowMs() - startedAtMs) / 1000),
          turns: sessionState.turns,
          last_latency_ms: sessionState.lastLatencyMs,
          last_error: sessionState.lastError,
          ...settings.publicSnapshot(),
        };
      },
    };

    this._sessions.set(sessionId, sessionState);

    let stopWatch = false;
    const graceMs = this._options.connectGraceMs ?? CONNECT_GRACE_SECS * 1000;
    const watchMs = this._options.connectWatchMs ?? CONNECT_WATCH_SECS * 1000;
    const pollMs = this._options.connectPollMs ?? 250;

    const watchPromise = (async () => {
      const deadline = this._nowMonoMs() + watchMs;
      let joinedSince: number | null = null;
      while (!stopWatch && sessionState.connectedAtMs === null && this._nowMonoMs() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        if (stopWatch || sessionState.connectedAtMs !== null) return;
        if (!connection.isConnected()) {
          joinedSince = null;
          continue;
        }
        joinedSince = joinedSince ?? this._nowMonoMs();
        if (this._nowMonoMs() - joinedSince < graceMs) {
          continue;
        }
        await connection.connect();
        return;
      }
    })();

    const hooks: MyraaSessionRunHooks = {
      async onClientConnected() {
        if (sessionState.connectedAtMs === null) {
          sessionState.connectedAtMs = nowMs();
        }
        if (clipEars) {
          await clipEars.start();
        }
        if (liveEars) {
          await liveEars.connect();
        }
        if (agentService) {
          await agentService.start();
        }
        if (settings.session.greeting && settings.agent.greet) {
          const brainAny = agentService?.brain as { resuming?: boolean } | undefined;
          const resumed = Boolean(brainAny?.resuming);
          context.push({ role: 'user', content: openingCue(settings, resumed) });
          await worker.queueFrames([{ type: 'llm_run' }]);
        }
      },
      async onClientDisconnected() {
        await worker.cancel('client disconnected');
      },
      async onLatencyMeasured(seconds) {
        sessionState.turns += 1;
        sessionState.lastLatencyMs = Math.round(seconds * 1000);
        await worker.queueFrame({
          type: 'server_message',
          data: { type: 'stonic-latency', ms: sessionState.lastLatencyMs },
        });
      },
      async onPipelineError(err) {
        const part =
          err.part === 'ears' || err.part === 'voice' || err.part === 'brain' || err.part === 'session'
            ? (err.part as ErrorPart)
            : undefined;
        const described = describePipelineError(
          { error: err.detail, part, category: err.category ?? null },
          settings
        );
        const msg =
          err.code && err.code !== 'clip_stt' && err.code !== 'live_stt' && err.code !== 'pipeline_error'
            ? { ...described, code: err.code }
            : described;
        sessionState.lastError = { ...msg, at: Math.round(nowMs() / 1000) };
        await worker.queueFrame({ type: 'server_message', data: { ...msg } });
      },
      async onIdleTimeout() {
        const brainAny = agentService?.brain as { jobs?: string[]; reminderSoon?: boolean } | undefined;
        if (brainAny?.jobs && brainAny.jobs.length > 0) {
          return;
        }
        if (brainAny?.reminderSoon) {
          return;
        }
        await worker.queueFrame({ type: 'server_message', data: { type: 'stonic-idle' } });
        await worker.cancel('idle timeout');
      },
      async onBotStartedSpeaking() {
        if (!firstAudioLogged) {
          firstAudioLogged = true;
        }
      },
    };

    try {
      await runner(
        {
          sessionId,
          settings,
          stt,
          speaker,
          userTurn,
          llmPlan,
          screen,
          channel,
          bridge,
          clipEars,
          liveEars,
          context,
          agentService,
          worker,
        },
        hooks
      );
      return {
        started: true,
        sessionId,
        reason: cancelledReason ?? undefined,
      };
    } finally {
      stopWatch = true;
      await watchPromise;
      if (clipEars) await clipEars.stop();
      if (liveEars) await liveEars.disconnect();
      if (bridge) bridge.close();
      if (screen) await screen.close({ cancelHands: true });
      if (agentService) {
        try {
          await agentService.discard();
        } catch {
          // Best-effort brain disposal
        }
      }
      this._sessions.delete(sessionId);
    }
  }
}
