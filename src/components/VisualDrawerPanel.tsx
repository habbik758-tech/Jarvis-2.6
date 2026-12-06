import React, { useEffect, useRef, useState } from 'react';
import { X, Sparkles, Square, Play, RotateCcw } from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';

interface VisualDrawerPanelProps {
  onClose: () => void;
  initialBrief?: string;
}

function unwrapHtmlFences(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed
    .replace(/^```(?:html)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
}

const QUICK_BRIEFS = [
  'Daily Focus Pomodoro Timer',
  'EMI & SIP Planner',
  'Interactive Solar System cards',
];

export const VisualDrawerPanel: React.FC<VisualDrawerPanelProps> = ({
  onClose,
  initialBrief = '',
}) => {
  const { runVisualHub, stopVisualHub } = useAssistant();
  const [brief, setBrief] = useState<string>(initialBrief);
  const [runId, setRunId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [rawHtml, setRawHtml] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastStartedBriefRef = useRef<string>('');

  const stopPolling = () => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, []);

  const startGeneration = async (promptText: string) => {
    const cleanPrompt = promptText.trim();
    if (!cleanPrompt || isRunning) return;

    stopPolling();
    setErrorMsg('');
    setRawHtml('');
    setIsRunning(true);

    try {
      const res = await runVisualHub(cleanPrompt);
      if (!res?.ok || !res?.run) {
        setIsRunning(false);
        setErrorMsg(res?.message || res?.code || 'Unable to start Visual Drawer.');
        return;
      }

      const activeRunId = String(res.run);
      setRunId(activeRunId);

      pollRef.current = setInterval(async () => {
        try {
          const statusRes = await fetch(
            `/api/myraa/visual/status?run=${encodeURIComponent(activeRunId)}`
          );
          const statusData = await statusRes.json().catch(() => ({}));
          const runState = statusData?.runState;

          if (runState && typeof runState === 'object') {
            if (typeof runState.html === 'string' && runState.html) {
              setRawHtml(unwrapHtmlFences(runState.html));
            }
            if (runState.status && runState.status !== 'running') {
              stopPolling();
              setIsRunning(false);
              if (runState.status === 'failed') {
                setErrorMsg(
                  String(runState.detail || runState.error || 'Visual generation failed.')
                );
              }
            }
            return;
          }

          const evRes = await fetch('/api/myraa/host/events');
          const evData = await evRes.json().catch(() => ({}));
          const events = Array.isArray(evData?.events) ? evData.events : [];

          let accumulated = '';
          let doneEvent: Record<string, any> | null = null;

          for (const rec of events) {
            if (rec?.event !== 'visual' || rec?.data?.run !== activeRunId) continue;
            if (rec.data.kind === 'delta' && typeof rec.data.text === 'string') {
              accumulated += rec.data.text;
            } else if (rec.data.kind === 'done') {
              doneEvent = rec.data;
            }
          }

          if (accumulated) {
            setRawHtml(unwrapHtmlFences(accumulated));
          }

          if (doneEvent) {
            stopPolling();
            setIsRunning(false);
            if (doneEvent.status === 'failed') {
              setErrorMsg(
                String(doneEvent.detail || doneEvent.error || 'Visual generation failed.')
              );
            }
          }
        } catch {
          // ignore transient poll errors
        }
      }, 350);
    } catch (err: any) {
      setIsRunning(false);
      setErrorMsg(err?.message || 'Visual Drawer request failed.');
    }
  };

  useEffect(() => {
    const clean = initialBrief.trim();
    if (clean && clean !== lastStartedBriefRef.current) {
      lastStartedBriefRef.current = clean;
      setBrief(clean);
      void startGeneration(clean);
    }
  }, [initialBrief]);

  const handleStop = async () => {
    if (!runId) return;
    await stopVisualHub(runId);
    stopPolling();
    setIsRunning(false);
  };

  const previewHtml = unwrapHtmlFences(rawHtml);

  return (
    <div className="flex flex-col h-full bg-[#faf8f5] dark:bg-[#09090b]">
      {/* Drawer Header */}
      <div className="px-4 py-3 border-b border-[var(--stonic-border)] flex items-center justify-between bg-white dark:bg-zinc-900">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 truncate">
              Visual Drawer
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">
              Interactive cards, charts &amp; mini-tools
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close Visual Drawer"
          className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 transition"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Brief Input */}
      <div className="p-3.5 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 space-y-2.5">
        <div className="flex gap-2">
          <input
            type="text"
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void startGeneration(brief);
            }}
            placeholder="Describe a visual card, chart, or tool..."
            className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] dark:focus:border-[#e07148] text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none"
          />
          {isRunning ? (
            <button
              type="button"
              onClick={() => void handleStop()}
              className="min-h-[44px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 transition shrink-0"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void startGeneration(brief)}
              disabled={!brief.trim()}
              className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] dark:hover:bg-[#ea825b] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 transition shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Draw</span>
            </button>
          )}
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-0.5 stonic-scroll">
          {QUICK_BRIEFS.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                setBrief(item);
                void startGeneration(item);
              }}
              className="min-h-[36px] px-3 rounded-lg whitespace-nowrap bg-[#f3efe8] dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-700 border border-[var(--stonic-border)] text-[11px] font-medium transition"
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      {/* Sandboxed HTML Stage */}
      <div className="flex-1 p-3.5 overflow-hidden flex flex-col">
        {errorMsg && (
          <div className="mb-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => void startGeneration(brief)}
              className="min-h-[36px] px-3 rounded-lg bg-rose-600 text-white text-[11px] font-semibold flex items-center gap-1 shrink-0"
            >
              <RotateCcw className="w-3 h-3" />
              Retry
            </button>
          </div>
        )}

        {previewHtml ? (
          <iframe
            sandbox="allow-scripts"
            srcDoc={previewHtml}
            title="Stonic Visual Drawer"
            className="w-full flex-1 rounded-2xl border border-[var(--stonic-border)] bg-white"
          />
        ) : (
          <div className="flex-1 rounded-2xl border border-dashed border-[var(--stonic-border)] flex flex-col items-center justify-center text-center p-6 space-y-2">
            <Sparkles className="w-7 h-7 text-[#c85a32] dark:text-[#e07148]" />
            <p className="font-editorial font-semibold text-base text-zinc-900 dark:text-zinc-100">
              {isRunning ? 'Drawing your visual page...' : 'Visual stage ready'}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xs leading-relaxed">
              Generate interactive timers, calculators, diagrams, or study cards inline beside your conversation.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
