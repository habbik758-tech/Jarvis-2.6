import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Send,
  Clock,
  Trash2,
  Plus,
  Brain,
  Sparkles,
  Loader2,
  AlertCircle,
  FileText,
  MapPin,
  ExternalLink,
} from 'lucide-react';
import { useAssistant } from '../../context/AssistantContext';

interface DeviceActionsModalProps {
  modalType: string;
  payload: any;
  onClose: () => void;
}

export const DeviceActionsModal: React.FC<DeviceActionsModalProps> = ({
  modalType,
  payload,
  onClose,
}) => {
  const {
    settings,
    speakText,
    memories,
    addMemory,
    deleteMemory,
    clearAllMemories,
    reminders,
    addReminder,
    deleteReminder,
    reflectSoul,
    fetchSoulNotes,
  } = useAssistant();

  const companionName = 'J.A.R.V.I.S';

  const [waNumber, setWaNumber] = useState<string>(payload?.contactName || '');
  const [waMsg, setWaMsg] = useState<string>(
    payload?.message || `Hello, ${companionName} ki taraf se message!`
  );

  const [newMemContent, setNewMemContent] = useState<string>('');
  const [newMemCategory, setNewMemCategory] = useState<string>('personal');

  const [soulPrompt, setSoulPrompt] = useState<string>(
    payload?.soulPrompt ||
      'Review my saved memories and highlight key routines, preferences, and action items.'
  );
  const [isReflecting, setIsReflecting] = useState<boolean>(false);
  const [soulResult, setSoulResult] = useState<{
    ok?: boolean;
    text?: string;
    error?: string;
  } | null>(null);
  const [soulNotes, setSoulNotes] = useState<Array<{ file: string; bytes: number; preview: string }>>(
    []
  );
  const autoReflectedRef = useRef<boolean>(false);

  const [newRemText, setNewRemText] = useState<string>('');
  const [newRemTime, setNewRemTime] = useState<string>('5:00 PM');

  useEffect(() => {
    setWaNumber(payload?.contactName || '');
    setWaMsg(payload?.message || `Hello, ${companionName} ki taraf se message!`);
    if (payload?.soulPrompt) {
      setSoulPrompt(payload.soulPrompt);
    }
  }, [payload, modalType, companionName]);

  useEffect(() => {
    if (modalType === 'memory-brain') {
      void fetchSoulNotes()
        .then((d) => setSoulNotes(d.notes))
        .catch(() => {});
      if (payload?.autoReflect && !autoReflectedRef.current) {
        autoReflectedRef.current = true;
        void handleRunSoulReflect(
          payload?.soulMode === 'sleep' ? 'sleep' : 'moment',
          payload?.soulPrompt
        );
      }
    }
  }, [modalType]);

  const handleRunSoulReflect = async (mode: 'moment' | 'sleep', customPrompt?: string) => {
    setIsReflecting(true);
    setSoulResult(null);
    try {
      const res = await reflectSoul((customPrompt ?? soulPrompt).trim(), mode);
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

  const waDigits = waNumber.replace(/[^\d]/g, '');
  const waHref = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(waMsg)}`
    : `https://wa.me/?text=${encodeURIComponent(waMsg)}`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-zinc-950/75 backdrop-blur-xs">
      <div className="bg-[#faf8f5] dark:bg-[#09090b] border border-[var(--stonic-border)] rounded-3xl max-w-md w-full overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
        <div className="px-5 py-3.5 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex items-center justify-between">
          <h3 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100 capitalize">
            {modalType.replace('-', ' ')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4 stonic-scroll">
          {/* WHATSAPP */}
          {modalType === 'whatsapp' && (
            <div className="space-y-4">
              <div>
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Phone Number (optional, with country code)
                </label>
                <input
                  type="text"
                  value={waNumber}
                  onChange={(e) => setWaNumber(e.target.value)}
                  className="w-full min-h-[44px] mt-1 px-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                  placeholder="e.g. +91 98765 43210"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Message Content
                </label>
                <textarea
                  rows={3}
                  value={waMsg}
                  onChange={(e) => setWaMsg(e.target.value)}
                  className="w-full mt-1 p-3 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                  placeholder="Type WhatsApp message..."
                />
              </div>

              <a
                href={waHref}
                target="_blank"
                rel="noreferrer"
                onClick={() => speakText('WhatsApp message bhejne ke liye khol diya hai.')}
                className="w-full min-h-[44px] rounded-xl bg-emerald-600 text-white text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-emerald-700 transition"
              >
                <Send className="w-4 h-4" />
                <span>Open WhatsApp</span>
              </a>
            </div>
          )}

          {/* MEMORY BRAIN & SOUL REFLECTION */}
          {modalType === 'memory-brain' && (
            <div className="space-y-4">
              <div className="p-3 rounded-2xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] flex items-center gap-2.5">
                <Brain className="w-5 h-5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
                <p className="text-xs text-zinc-700 dark:text-zinc-200">
                  {companionName} stores persistent context in your Soul Memory vault (.jarvis-soul-memory).
                </p>
              </div>

              <div className="space-y-2">
                <input
                  type="text"
                  value={newMemContent}
                  onChange={(e) => setNewMemContent(e.target.value)}
                  placeholder="e.g. Meri favorite coffee cappuccino hai..."
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                />
                <div className="flex justify-between items-center gap-2">
                  <select
                    value={newMemCategory}
                    onChange={(e) => setNewMemCategory(e.target.value)}
                    className="min-h-[42px] text-xs px-3 rounded-xl border border-[var(--stonic-border)] bg-white dark:bg-zinc-900 text-zinc-800 dark:text-zinc-200"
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
                      const trimmed = newMemContent.trim();
                      if (trimmed) {
                        void addMemory(trimmed, newMemCategory);
                        setNewMemContent('');
                        speakText('Maine ye baat yaad rakh li hai, boss.', false);
                      }
                    }}
                    className="min-h-[42px] px-4 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold disabled:opacity-40 transition flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Save Memory</span>
                  </button>
                </div>
              </div>

              <div className="space-y-2 max-h-44 overflow-y-auto stonic-scroll pt-1">
                {memories.length === 0 ? (
                  <p className="text-xs text-zinc-500 text-center py-4">Abhi koi memory saved nahi hai.</p>
                ) : (
                  memories.map((m) => (
                    <div
                      key={m.id}
                      className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex items-start justify-between gap-2"
                    >
                      <div>
                        <span className="text-[10px] uppercase font-semibold text-[#c85a32] dark:text-[#e07148]">
                          {m.category}
                        </span>
                        <p className="text-xs text-zinc-800 dark:text-zinc-200 mt-0.5">{m.content}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void deleteMemory(m.id)}
                        className="min-w-[36px] min-h-[36px] flex items-center justify-center text-zinc-400 hover:text-rose-500 transition"
                        title="Forget"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {memories.length > 0 && (
                <button
                  type="button"
                  onClick={() => void clearAllMemories()}
                  className="w-full min-h-[40px] text-xs text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-xl transition font-medium"
                >
                  Clear All Stored Memories
                </button>
              )}

              <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148] flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Soul Memory Reflection
                  </span>
                  <span className="text-[11px] font-mono-tabular text-zinc-500">
                    {soulNotes.length} note{soulNotes.length === 1 ? '' : 's'}
                  </span>
                </div>

                <input
                  type="text"
                  value={soulPrompt}
                  onChange={(e) => setSoulPrompt(e.target.value)}
                  placeholder="Ask Soul to reflect or organize notes..."
                  className="w-full min-h-[42px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                />

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={isReflecting}
                    onClick={() => void handleRunSoulReflect('moment')}
                    className="min-h-[42px] px-3 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold disabled:opacity-50 transition flex items-center justify-center gap-1.5"
                  >
                    {isReflecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    <span>Reflect Now</span>
                  </button>
                  <button
                    type="button"
                    disabled={isReflecting}
                    onClick={() => void handleRunSoulReflect('sleep')}
                    className="min-h-[42px] px-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200 text-xs font-semibold disabled:opacity-50 transition flex items-center justify-center gap-1.5"
                  >
                    <Brain className="w-3.5 h-3.5" />
                    <span>Deep Organize</span>
                  </button>
                </div>

                {soulResult && (
                  <div
                    className={`p-2.5 rounded-xl border text-xs ${
                      soulResult.ok
                        ? 'bg-[#f3efe8]/70 dark:bg-zinc-800/80 border-[var(--stonic-border)] text-zinc-800 dark:text-zinc-200'
                        : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {soulResult.ok ? (
                      <p className="whitespace-pre-wrap leading-relaxed">{soulResult.text}</p>
                    ) : (
                      <div className="flex items-start gap-1.5">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{soulResult.error || 'Soul reflection unavailable.'}</span>
                      </div>
                    )}
                  </div>
                )}

                {soulNotes.length > 0 && (
                  <div className="pt-1 space-y-1">
                    {soulNotes.slice(0, 2).map((n) => (
                      <div
                        key={n.file}
                        className="p-2 rounded-xl bg-[#f3efe8]/60 dark:bg-zinc-800/60 border border-[var(--stonic-border)] text-[11px] flex items-center justify-between font-mono-tabular text-zinc-700 dark:text-zinc-300"
                      >
                        <span className="flex items-center gap-1.5">
                          <FileText className="w-3 h-3 text-[#c85a32] dark:text-[#e07148]" />
                          {n.file}
                        </span>
                        <span>{n.bytes} B</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* REMINDERS */}
          {modalType === 'reminders' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <input
                  type="text"
                  value={newRemText}
                  onChange={(e) => setNewRemText(e.target.value)}
                  placeholder="Reminder message (e.g. Shaam 5 baje call karna hai)"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newRemTime}
                    onChange={(e) => setNewRemTime(e.target.value)}
                    placeholder="Time (e.g. 5:00 PM)"
                    className="flex-1 min-h-[44px] px-3.5 rounded-xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-900 dark:text-zinc-100"
                  />
                  <button
                    type="button"
                    disabled={!newRemText.trim()}
                    onClick={() => {
                      const trimmed = newRemText.trim();
                      if (trimmed) {
                        void addReminder(trimmed, newRemTime.trim() || '5:00 PM');
                        setNewRemText('');
                        speakText(`Reminder scheduled: ${trimmed} for ${newRemTime.trim() || '5:00 PM'}.`, false);
                      }
                    }}
                    className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold disabled:opacity-40 transition"
                  >
                    Add
                  </button>
                </div>
              </div>

              <div className="space-y-2 max-h-52 overflow-y-auto stonic-scroll">
                {reminders.length === 0 ? (
                  <p className="text-xs text-zinc-500 text-center py-4">No active reminders.</p>
                ) : (
                  reminders.map((r) => (
                    <div
                      key={r.id}
                      className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex items-center justify-between"
                    >
                      <div className="flex items-center gap-2.5">
                        <Clock className="w-4 h-4 text-[#c85a32] dark:text-[#e07148]" />
                        <div>
                          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{r.message}</p>
                          <p className="text-[11px] text-zinc-500">{r.timeString}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void deleteReminder(r.id)}
                        className="min-w-[36px] min-h-[36px] flex items-center justify-center text-zinc-400 hover:text-rose-500 transition"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* GOOGLE MAPS */}
          {modalType === 'maps' && (
            <div className="space-y-4">
              <div className="p-3 rounded-2xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] flex items-center gap-2.5">
                <MapPin className="w-5 h-5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
                <div>
                  <p className="text-[11px] uppercase tracking-wider font-semibold text-[#c85a32] dark:text-[#e07148]">
                    Google Maps Navigation
                  </p>
                  <p className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                    {String(payload?.query || 'Connaught Place New Delhi')}
                  </p>
                </div>
              </div>

              <div className="rounded-2xl overflow-hidden border border-[var(--stonic-border)] h-60 bg-[#f3efe8] dark:bg-zinc-800">
                <iframe
                  title="Google Maps Preview"
                  src={`https://maps.google.com/maps?q=${encodeURIComponent(
                    String(payload?.query || 'Connaught Place New Delhi')
                  )}&output=embed`}
                  className="w-full h-full border-0"
                  loading="lazy"
                />
              </div>

              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                  String(payload?.query || 'Connaught Place New Delhi')
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[44px] rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Open in Google Maps</span>
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
