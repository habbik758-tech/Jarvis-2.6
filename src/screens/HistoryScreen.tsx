import React, { useCallback, useEffect, useState } from 'react';
import {
  Briefcase,
  Brain,
  MessageCircle,
  Play,
  Square,
  Trash2,
  Clock,
  CheckCircle2,
  AlertCircle,
  Plus,
  Sparkles,
  Loader2,
  FileText,
  Volume2,
  ArrowRight,
} from 'lucide-react';
import { useAssistant } from '../context/AssistantContext';
import { EMOTION_MAP } from '../data/emotionsData';

interface HistoryScreenProps {
  onOpenVoiceModal: () => void;
  onSwitchToTalk?: () => void;
}

type DeskSubTab = 'tasks' | 'soul' | 'talks';

interface DeskStatusSnapshot {
  desk: string;
  open: boolean;
  busy: boolean;
  task: string;
  steps: number;
  jobs: string[];
  starting: boolean;
  stopping: boolean;
}

interface ScheduleEntry {
  id: string;
  cron: string;
  prompt: string;
  recurring: boolean;
}

export const HistoryScreen: React.FC<HistoryScreenProps> = ({
  onOpenVoiceModal,
  onSwitchToTalk,
}) => {
  const {
    history,
    clearHistory,
    speakText,
    settings,
    submitWorkTask,
    stopWorkTask,
    closeWorkDesk,
    fetchSchedules,
    createSchedule,
    deleteSchedule,
    memories,
    addMemory,
    deleteMemory,
    clearAllMemories,
    reflectSoul,
    fetchSoulNotes,
  } = useAssistant();

  const [subTab, setSubTab] = useState<DeskSubTab>('tasks');

  // Work Desk & Schedules state
  const deskId = 'jarvis_main';
  const [taskInput, setTaskInput] = useState<string>('');
  const [deskStatus, setDeskStatus] = useState<DeskStatusSnapshot | null>(null);
  const [reports, setReports] = useState<
    Array<{ status: string; report: string; error?: string; steps: number }>
  >([]);
  const [schedules, setSchedules] = useState<ScheduleEntry[]>([]);
  const [newSchedPrompt, setNewSchedPrompt] = useState<string>('');
  const [newSchedCron, setNewSchedCron] = useState<string>('0 9 * * *');
  const [taskError, setTaskError] = useState<string>('');
  const [isSubmittingTask, setIsSubmittingTask] = useState<boolean>(false);

  // Soul Memory state
  const [newMemContent, setNewMemContent] = useState<string>('');
  const [newMemCategory, setNewMemCategory] = useState<string>('personal');
  const [soulPrompt, setSoulPrompt] = useState<string>(
    'Review my saved memories and highlight key routines, preferences, and action items.'
  );
  const [isReflecting, setIsReflecting] = useState<boolean>(false);
  const [soulResult, setSoulResult] = useState<{
    ok?: boolean;
    text?: string;
    error?: string;
  } | null>(null);
  const [soulNotes, setSoulNotes] = useState<Array<{ file: string; bytes: number; preview: string }>>([]);

  const refreshDesk = useCallback(async () => {
    try {
      const [statusRes, eventsRes, schedData] = await Promise.all([
        fetch(`/api/myraa/work/status?desk=${encodeURIComponent(deskId)}`)
          .then((r) => r.json())
          .catch(() => null),
        fetch(`/api/myraa/work/events?desk=${encodeURIComponent(deskId)}`)
          .then((r) => r.json())
          .catch(() => ({ events: [] })),
        fetchSchedules().catch(() => ({ tasks: [], dueSoon: false })),
      ]);

      if (statusRes && typeof statusRes === 'object' && 'desk' in statusRes) {
        setDeskStatus(statusRes as DeskStatusSnapshot);
      }

      const evs = Array.isArray(eventsRes?.events) ? eventsRes.events : [];
      const doneReports: Array<{ status: string; report: string; error?: string; steps: number }> =
        [];
      for (const rec of evs) {
        if (rec?.event === 'work' && rec?.data?.kind === 'done') {
          doneReports.push({
            status: String(rec.data.status || 'completed'),
            report: String(rec.data.report || ''),
            error: rec.data.error ? String(rec.data.error) : '',
            steps: Number(rec.data.steps || 0),
          });
        }
      }
      setReports(doneReports.slice(-6).reverse());
      setSchedules(Array.isArray(schedData?.tasks) ? schedData.tasks : []);
    } catch {
      // ignore transient error
    }
  }, [fetchSchedules]);

  useEffect(() => {
    if (subTab !== 'tasks') return;
    void refreshDesk();
    const timer = setInterval(() => {
      void refreshDesk();
    }, 1200);
    return () => clearInterval(timer);
  }, [refreshDesk, subTab]);

  useEffect(() => {
    if (subTab !== 'soul') return;
    void fetchSoulNotes()
      .then((d) => setSoulNotes(d.notes))
      .catch(() => {});
  }, [fetchSoulNotes, subTab]);

  const handleSubmitTask = async () => {
    const clean = taskInput.trim();
    if (!clean || isSubmittingTask) return;
    setTaskError('');
    setIsSubmittingTask(true);
    try {
      const res = await submitWorkTask(clean, deskId);
      if (!res?.ok) {
        setTaskError(res?.error || res?.code || 'Unable to start task.');
      } else {
        setTaskInput('');
      }
      await refreshDesk();
    } catch (err: any) {
      setTaskError(err?.message || 'Task submission failed.');
    } finally {
      setIsSubmittingTask(false);
    }
  };

  const handleRunSoulReflect = async (mode: 'moment' | 'sleep') => {
    setIsReflecting(true);
    setSoulResult(null);
    try {
      const res = await reflectSoul(soulPrompt.trim(), mode);
      setSoulResult(res);
      if (Array.isArray(res?.notes)) {
        setSoulNotes(res.notes);
      } else {
        const latest = await fetchSoulNotes();
        setSoulNotes(latest.notes);
      }
      if (res?.ok && res?.text) {
        speakText(res.text);
      }
    } catch (err: any) {
      setSoulResult({ ok: false, error: err?.message || 'Soul reflection failed.' });
    } finally {
      setIsReflecting(false);
    }
  };

  const companionName = 'J.A.R.V.I.S';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-5 pb-8 space-y-5">
      {/* Header + Segmented Workspace Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
            Workspace
          </p>
          <h2 className="text-2xl sm:text-3xl font-editorial font-bold text-zinc-900 dark:text-zinc-50">
            Desk &amp; Memory
          </h2>
        </div>

        <div
          role="tablist"
          aria-label="Desk sections"
          className="inline-flex p-1 rounded-2xl bg-[#f3efe8] dark:bg-zinc-900 border border-[var(--stonic-border)]"
        >
          {(
            [
              { id: 'tasks', label: 'Tasks', icon: Briefcase },
              { id: 'soul', label: 'Soul Memory', icon: Brain },
              { id: 'talks', label: `Talks (${history.length})`, icon: MessageCircle },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(item.id)}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                  active
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <Icon className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: TASKS & SCHEDULES */}
      {subTab === 'tasks' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Task Runner */}
          <div className="lg:col-span-7 stonic-surface rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                  Background Task Desk
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Delegate multi-step research, drafting, or planning tasks.
                </p>
              </div>
              {deskStatus?.open && (
                <div className="flex items-center gap-2">
                  {deskStatus.busy && (
                    <button
                      type="button"
                      onClick={() => void stopWorkTask(deskId).then(refreshDesk)}
                      className="min-h-[38px] px-3 rounded-xl bg-rose-600 text-white text-xs font-semibold flex items-center gap-1"
                    >
                      <Square className="w-3 h-3" />
                      Stop
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void closeWorkDesk(deskId).then(refreshDesk)}
                    className="min-h-[38px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-medium text-zinc-700 dark:text-zinc-200"
                  >
                    Reset Desk
                  </button>
                </div>
              )}
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={taskInput}
                onChange={(e) => setTaskInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSubmitTask();
                }}
                placeholder="Assign a multi-step task to your desk..."
                className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] text-sm text-zinc-900 dark:text-zinc-100 outline-none"
              />
              <button
                type="button"
                onClick={() => void handleSubmitTask()}
                disabled={!taskInput.trim() || isSubmittingTask}
                className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 transition"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run</span>
              </button>
            </div>

            {deskStatus?.busy && (
              <div className="p-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-700 dark:text-zinc-200 flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-[#c85a32] dark:text-[#e07148]" />
                <span className="font-mono-tabular">
                  Executing step {deskStatus.steps}: {deskStatus.task}
                </span>
              </div>
            )}

            {taskError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{taskError}</span>
              </div>
            )}

            <div className="space-y-2.5">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Recent Reports
              </h4>
              {reports.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center border border-dashed border-[var(--stonic-border)] rounded-2xl">
                  No completed desk reports yet.
                </p>
              ) : (
                reports.map((rep, idx) => {
                  const isFailed = rep.status === 'failed';
                  return (
                    <div
                      key={idx}
                      className="p-3.5 rounded-2xl bg-[#f3efe8]/60 dark:bg-zinc-800/70 border border-[var(--stonic-border)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={`font-semibold flex items-center gap-1 capitalize ${
                            isFailed ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {isFailed ? (
                            <AlertCircle className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          {rep.status}
                        </span>
                        <span className="font-mono-tabular text-zinc-500 dark:text-zinc-400">
                          {rep.steps} steps
                        </span>
                      </div>
                      <p className="text-xs text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed">
                        {rep.report || rep.error || (isFailed ? 'Task failed.' : 'Done.')}
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Durable Schedules */}
          <div className="lg:col-span-5 stonic-surface rounded-3xl p-5 space-y-4">
            <div>
              <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                Schedules ({schedules.length})
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Recurring reminders and automated desk routines.
              </p>
            </div>

            <div className="space-y-2">
              <input
                type="text"
                value={newSchedPrompt}
                onChange={(e) => setNewSchedPrompt(e.target.value)}
                placeholder="Schedule prompt (e.g. Morning briefing)"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 outline-none"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={newSchedCron}
                  onChange={(e) => setNewSchedCron(e.target.value)}
                  placeholder="0 9 * * *"
                  className="w-32 min-h-[44px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 font-mono-tabular text-xs text-zinc-900 dark:text-zinc-100 outline-none"
                />
                <button
                  type="button"
                  disabled={!newSchedPrompt.trim()}
                  onClick={() => {
                    if (!newSchedPrompt.trim()) return;
                    void createSchedule(newSchedPrompt.trim(), newSchedCron.trim() || '0 9 * * *', true).then(() => {
                      setNewSchedPrompt('');
                      void refreshDesk();
                    });
                  }}
                  className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40 transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Schedule</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {schedules.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 py-4 text-center border border-dashed border-[var(--stonic-border)] rounded-2xl">
                  No schedules created yet.
                </p>
              ) : (
                schedules.map((sch) => (
                  <div
                    key={sch.id}
                    className="p-3 rounded-2xl bg-[#f3efe8]/60 dark:bg-zinc-800/70 border border-[var(--stonic-border)] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Clock className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {sch.prompt}
                        </p>
                        <p className="text-[11px] font-mono-tabular text-zinc-500 dark:text-zinc-400">
                          {sch.cron} · {sch.recurring ? 'Recurring' : 'One-shot'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void deleteSchedule(sch.id).then(refreshDesk)}
                      aria-label="Delete schedule"
                      className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-zinc-400 hover:text-rose-600 transition shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SOUL MEMORY */}
      {subTab === 'soul' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Stored Memories */}
          <div className="lg:col-span-6 stonic-surface rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                  Personal Memories ({memories.length})
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Facts and preferences synced with {companionName}.
                </p>
              </div>
              {memories.length > 0 && (
                <button
                  type="button"
                  onClick={() => void clearAllMemories()}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-medium text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition"
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="space-y-2">
              <input
                type="text"
                value={newMemContent}
                onChange={(e) => setNewMemContent(e.target.value)}
                placeholder="Save something to remember (e.g. Favorite coffee is cappuccino)"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 outline-none"
              />
              <div className="flex items-center justify-between gap-2">
                <select
                  value={newMemCategory}
                  onChange={(e) => setNewMemCategory(e.target.value)}
                  className="min-h-[44px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-800 dark:text-zinc-200"
                >
                  <option value="personal">Personal</option>
                  <option value="routine">Routine</option>
                  <option value="facts">Fact</option>
                  <option value="projects">Project</option>
                </select>
                <button
                  type="button"
                  disabled={!newMemContent.trim()}
                  onClick={() => {
                    const clean = newMemContent.trim();
                    if (!clean) return;
                    void addMemory(clean, newMemCategory);
                    setNewMemContent('');
                    speakText(`Maine ye baat yaad rakh li hai, ${settings.nickname}.`, false);
                  }}
                  className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>Save Memory</span>
                </button>
              </div>
            </div>

            <div className="space-y-2 max-h-80 overflow-y-auto stonic-scroll">
              {memories.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400 py-6 text-center">
                  No personal memories saved yet.
                </p>
              ) : (
                memories.map((m) => (
                  <div
                    key={m.id}
                    className="p-3.5 rounded-2xl bg-[#f3efe8]/60 dark:bg-zinc-800/70 border border-[var(--stonic-border)] flex items-start justify-between gap-2.5"
                  >
                    <div className="min-w-0">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                        {m.category}
                      </span>
                      <p className="text-xs sm:text-sm text-zinc-800 dark:text-zinc-200 mt-0.5 leading-relaxed">
                        {m.content}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void deleteMemory(m.id)}
                      aria-label="Delete memory"
                      className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-zinc-400 hover:text-rose-600 transition shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Soul Reflection Engine */}
          <div className="lg:col-span-6 stonic-surface rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                  Soul Reflection
                </h3>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Organize long-term context inside .jarvis-soul-memory
                </p>
              </div>
              <span className="font-mono-tabular text-xs text-zinc-500 dark:text-zinc-400">
                {soulNotes.length} notes
              </span>
            </div>

            <textarea
              rows={2}
              value={soulPrompt}
              onChange={(e) => setSoulPrompt(e.target.value)}
              className="w-full p-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none resize-none"
            />

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isReflecting}
                onClick={() => void handleRunSoulReflect('moment')}
                className="min-h-[44px] px-3 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
              >
                {isReflecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                <span>Reflect Now</span>
              </button>
              <button
                type="button"
                disabled={isReflecting}
                onClick={() => void handleRunSoulReflect('sleep')}
                className="min-h-[44px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 transition"
              >
                <Brain className="w-4 h-4" />
                <span>Deep Organize</span>
              </button>
            </div>

            {soulResult && (
              <div
                className={`p-3.5 rounded-2xl border text-xs leading-relaxed ${
                  soulResult.ok
                    ? 'bg-[#f3efe8]/70 dark:bg-zinc-800/80 border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200'
                    : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                }`}
              >
                {soulResult.ok ? (
                  <p className="whitespace-pre-wrap">{soulResult.text}</p>
                ) : (
                  <p>{soulResult.error || 'Soul reflection unavailable.'}</p>
                )}
              </div>
            )}

            {soulNotes.length > 0 && (
              <div className="space-y-1.5">
                {soulNotes.slice(0, 3).map((n) => (
                  <div
                    key={n.file}
                    className="p-3 rounded-xl bg-[#f3efe8]/60 dark:bg-zinc-800/60 border border-[var(--stonic-border)] flex items-center justify-between text-xs"
                  >
                    <span className="flex items-center gap-2 font-mono-tabular font-medium text-zinc-800 dark:text-zinc-200">
                      <FileText className="w-3.5 h-3.5 text-[#c85a32] dark:text-[#e07148]" />
                      {n.file}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-zinc-500 dark:text-zinc-400">
                      {n.bytes} B
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TALKS ARCHIVE */}
      {subTab === 'talks' && (
        <div className="stonic-surface rounded-3xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                Conversation Archive
              </h3>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Full log of past talks with {companionName}
              </p>
            </div>
            {history.length > 0 && (
              <button
                type="button"
                onClick={clearHistory}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:text-rose-600 flex items-center gap-1.5 transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </div>

          {history.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <p className="font-editorial text-lg font-semibold text-zinc-800 dark:text-zinc-200">
                No conversations saved yet
              </p>
              <button
                type="button"
                onClick={() => (onSwitchToTalk ? onSwitchToTalk() : onOpenVoiceModal())}
                className="min-h-[44px] px-5 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold inline-flex items-center gap-2"
              >
                <span>Start Talking</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {history.map((item) => (
                <div
                  key={item.id}
                  className={`p-4 rounded-2xl border ${
                    item.role === 'user'
                      ? 'bg-[#f3efe8] dark:bg-zinc-800/70 border-[var(--stonic-border)] ml-4 sm:ml-10'
                      : 'bg-white dark:bg-zinc-900 border-[var(--stonic-border)] mr-4 sm:mr-10'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 mb-1">
                    <span className="font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                      {item.role === 'user' ? settings.nickname || 'You' : companionName}
                    </span>
                    <span>{item.timestamp}</span>
                  </div>
                  <p className="text-sm text-zinc-800 dark:text-zinc-200 leading-relaxed whitespace-pre-wrap">
                    {item.content}
                  </p>
                  {item.role === 'assistant' && (
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {item.emotion && EMOTION_MAP[item.emotion]
                          ? `${EMOTION_MAP[item.emotion].label} (${EMOTION_MAP[item.emotion].labelHi})`
                          : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => speakText(item.spokenText || item.content, false, item.emotion)}
                        className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-[#c85a32] dark:text-[#e07148] hover:bg-[#f3efe8] dark:hover:bg-zinc-800 inline-flex items-center gap-1 transition"
                      >
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>Replay</span>
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
