import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Briefcase, Play, Square, Trash2, Clock, CheckCircle2, AlertCircle, Plus } from 'lucide-react';
import { useAssistant } from '../../context/AssistantContext';

interface WorkDeskModalProps {
  onClose: () => void;
  initialTask?: string;
  initialDesk?: string;
}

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

export const WorkDeskModal: React.FC<WorkDeskModalProps> = ({
  onClose,
  initialTask = '',
  initialDesk = 'jarvis_main',
}) => {
  const { submitWorkTask, stopWorkTask, closeWorkDesk, fetchSchedules, createSchedule, deleteSchedule } =
    useAssistant();
  const [deskId] = useState<string>(initialDesk || 'jarvis_main');
  const [taskInput, setTaskInput] = useState<string>(initialTask);
  const [deskStatus, setDeskStatus] = useState<DeskStatusSnapshot | null>(null);
  const [reports, setReports] = useState<Array<{ status: string; report: string; error?: string; steps: number }>>([]);
  const [schedules, setSchedules] = useState<ScheduleEntry[]>([]);
  const [newSchedPrompt, setNewSchedPrompt] = useState<string>('');
  const [newSchedCron, setNewSchedCron] = useState<string>('0 9 * * *');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const autoStartedRef = useRef<boolean>(false);

  const refreshDeskState = useCallback(async () => {
    try {
      const [statusRes, eventsRes, schedData] = await Promise.all([
        fetch(`/api/myraa/work/status?desk=${encodeURIComponent(deskId)}`).then((r) => r.json()).catch(() => null),
        fetch(`/api/myraa/work/events?desk=${encodeURIComponent(deskId)}`).then((r) => r.json()).catch(() => ({ events: [] })),
        fetchSchedules().catch(() => ({ tasks: [], dueSoon: false })),
      ]);

      if (statusRes && typeof statusRes === 'object' && 'desk' in statusRes) {
        setDeskStatus(statusRes as DeskStatusSnapshot);
      }

      const evs = Array.isArray(eventsRes?.events) ? eventsRes.events : [];
      const doneReports: Array<{ status: string; report: string; error?: string; steps: number }> = [];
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
      setReports(doneReports.slice(-5).reverse());
      setSchedules(Array.isArray(schedData?.tasks) ? schedData.tasks : []);
    } catch {
      // ignore transient error
    }
  }, [deskId, fetchSchedules]);

  useEffect(() => {
    void refreshDeskState();
    const timer = setInterval(() => {
      void refreshDeskState();
    }, 900);
    return () => clearInterval(timer);
  }, [refreshDeskState]);

  const handleSubmit = useCallback(
    async (overrideTask?: string) => {
      const clean = (overrideTask ?? taskInput).trim();
      if (!clean || isSubmitting) return;
      setErrorMsg('');
      setIsSubmitting(true);
      try {
        const res = await submitWorkTask(clean, deskId);
        if (!res?.ok) {
          setErrorMsg(res?.error || res?.code || 'Unable to start task.');
        } else {
          setTaskInput('');
        }
        await refreshDeskState();
      } catch (err: any) {
        setErrorMsg(err?.message || 'Task submission failed.');
      } finally {
        setIsSubmitting(false);
      }
    },
    [deskId, isSubmitting, refreshDeskState, submitWorkTask, taskInput]
  );

  useEffect(() => {
    if (initialTask.trim() && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void handleSubmit(initialTask);
    }
  }, [handleSubmit, initialTask]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-zinc-950/75 backdrop-blur-xs">
      <div className="bg-[#faf8f5] dark:bg-[#09090b] border border-[var(--stonic-border)] rounded-3xl max-w-lg w-full h-[84vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-3.5 border-b border-[var(--stonic-border)] flex items-center justify-between bg-white dark:bg-zinc-900">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] flex items-center justify-center">
              <Briefcase className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100">
                Task Desk
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Multi-step desk &amp; scheduled routines
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Task Desk"
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 space-y-2.5">
          <div className="flex gap-2">
            <input
              type="text"
              value={taskInput}
              onChange={(e) => setTaskInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSubmit();
              }}
              placeholder="Assign a multi-step task to your desk..."
              className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none"
            />
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={!taskInput.trim() || isSubmitting}
              className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 transition"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Run</span>
            </button>
          </div>

          {deskStatus?.open && (
            <div className="flex items-center justify-between gap-2 pt-1 text-xs">
              <span className="text-zinc-600 dark:text-zinc-300 truncate font-mono-tabular">
                {deskStatus.busy
                  ? `Running (${deskStatus.steps} steps)...`
                  : 'Desk ready for follow-up'}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {deskStatus.busy && (
                  <button
                    type="button"
                    onClick={() => void stopWorkTask(deskId).then(refreshDeskState)}
                    className="min-h-[38px] px-3 rounded-xl bg-rose-600 text-white text-xs font-semibold flex items-center gap-1"
                  >
                    <Square className="w-3 h-3" />
                    Stop
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void closeWorkDesk(deskId).then(refreshDeskState)}
                  className="min-h-[38px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 text-xs font-medium flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Reset Desk
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        <div className="flex-1 p-4 overflow-y-auto space-y-4 stonic-scroll">
          <div className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Recent Task Reports
            </h4>
            {reports.length === 0 ? (
              <div className="p-4 rounded-2xl border border-dashed border-[var(--stonic-border)] text-center text-xs text-zinc-500 dark:text-zinc-400">
                No completed desk reports yet.
              </div>
            ) : (
              <div className="space-y-2">
                {reports.map((rep, idx) => {
                  const isFailed = rep.status === 'failed';
                  const isStopped = rep.status === 'stopped';
                  return (
                    <div
                      key={idx}
                      className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          className={`font-semibold flex items-center gap-1 capitalize ${
                            isFailed
                              ? 'text-rose-600 dark:text-rose-400'
                              : isStopped
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {isFailed ? (
                            <AlertCircle className="w-3.5 h-3.5" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          )}
                          {rep.status}
                        </span>
                        <span className="font-mono-tabular text-zinc-400">{rep.steps} steps</span>
                      </div>
                      <p className="text-xs text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap">
                        {rep.report || rep.error || (isFailed ? 'Task failed.' : 'Done.')}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Scheduled Reminders ({schedules.length})
            </h4>

            <div className="flex gap-1.5">
              <input
                type="text"
                value={newSchedPrompt}
                onChange={(e) => setNewSchedPrompt(e.target.value)}
                placeholder="Add recurring desk schedule..."
                className="flex-1 min-h-[42px] px-3 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
              />
              <input
                type="text"
                value={newSchedCron}
                onChange={(e) => setNewSchedCron(e.target.value)}
                placeholder="0 9 * * *"
                className="w-24 min-h-[42px] px-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-[11px] font-mono-tabular text-zinc-800 dark:text-zinc-200"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newSchedPrompt.trim()) return;
                  void createSchedule(newSchedPrompt.trim(), newSchedCron.trim() || '0 9 * * *', true).then(() => {
                    setNewSchedPrompt('');
                    void refreshDeskState();
                  });
                }}
                disabled={!newSchedPrompt.trim()}
                className="min-h-[42px] px-3 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>

            {schedules.length === 0 ? (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                No scheduled workspace reminders found.
              </p>
            ) : (
              <div className="space-y-1.5">
                {schedules.map((sch) => (
                  <div
                    key={sch.id}
                    className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex items-start justify-between gap-2.5 text-xs"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <Clock className="w-4 h-4 text-[#c85a32] dark:text-[#e07148] shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <p className="font-medium text-zinc-900 dark:text-zinc-100 truncate">
                          {sch.prompt}
                        </p>
                        <p className="text-[11px] text-zinc-500 font-mono-tabular">
                          {sch.cron} · {sch.recurring ? 'Recurring' : 'One-shot'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void deleteSchedule(sch.id).then(refreshDeskState)}
                      className="min-w-[36px] min-h-[36px] flex items-center justify-center text-zinc-400 hover:text-rose-500 transition shrink-0"
                      title="Delete schedule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
