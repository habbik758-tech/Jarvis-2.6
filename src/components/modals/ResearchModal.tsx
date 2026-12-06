import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Search,
  Globe,
  Newspaper,
  BookOpen,
  Volume2,
  VolumeX,
  ExternalLink,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  ArrowRight,
  RefreshCw,
  Layers,
  HelpCircle,
  ShieldCheck,
  WifiOff,
  Mic,
} from 'lucide-react';
import { useAssistant } from '../../context/AssistantContext';
import { GroundingInfo, NewsArticle } from '../../types';

interface ResearchModalProps {
  onClose: () => void;
  initialTab?: 'search' | 'news' | 'deep_research';
  initialQuery?: string;
  initialCategory?: string;
}

const NEWS_CATEGORIES = [
  { id: 'India', label: 'India', query: 'India ki latest news batao' },
  { id: 'Odisha', label: 'Odisha', query: 'Odisha ki latest news batao' },
  { id: 'World', label: 'World', query: 'World news batao' },
  { id: 'Technology', label: 'Technology', query: 'Technology news batao' },
  { id: 'Science', label: 'Science', query: 'Science news batao' },
  { id: 'Education', label: 'Education', query: 'Education news batao' },
  { id: 'Business', label: 'Business', query: 'Business news batao' },
  { id: 'Sports', label: 'Sports', query: 'Sports news batao' },
];

const QUICK_RESEARCH_PROMPTS = [
  { label: 'India Latest News', mode: 'news' as const, category: 'India', query: 'India ki latest news batao' },
  { label: 'Odisha Latest News', mode: 'news' as const, category: 'Odisha', query: 'Odisha ki latest news batao' },
  { label: 'Deep Research: Quantum Computing & AI', mode: 'deep_research' as const, query: 'Quantum Computing aur AI par full research karo' },
  { label: 'ISRO Latest Missions', mode: 'deep_research' as const, query: 'ISRO ke latest missions ke baare mein detail mein batao' },
  { label: 'Weather New Delhi', mode: 'search' as const, query: 'New Delhi ka live weather aur temperature batao' },
];

export const ResearchModal: React.FC<ResearchModalProps> = ({
  onClose,
  initialTab = 'search',
  initialQuery = '',
  initialCategory = 'India',
}) => {
  const {
    settings,
    speakText,
    stopSpeaking,
    isSpeaking,
    isListening,
    isContinuousActive,
    startVoiceListening,
    stopVoiceListening,
    liveTranscript,
    latestResearchResult,
    setLatestResearchResult,
    history,
  } = useAssistant();

  const companionName = 'J.A.R.V.I.S';

  const [activeTab, setActiveTab] = useState<'search' | 'news' | 'deep_research'>(initialTab);
  const [queryInput, setQueryInput] = useState<string>(initialQuery);
  const [selectedCategory, setSelectedCategory] = useState<string>(
    initialCategory || latestResearchResult?.category || 'India'
  );

  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [progressStep, setProgressStep] = useState<number>(0);
  const [currentResult, setCurrentResult] = useState<GroundingInfo | null>(latestResearchResult);
  const [researchError, setResearchError] = useState<string>('');
  const [researchContext, setResearchContext] = useState<Array<{ role: string; content: string }>>(
    history.slice(-4).map((h) => ({ role: h.role, content: h.content }))
  );
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  const [newsArticles, setNewsArticles] = useState<NewsArticle[]>([]);
  const [newsSpokenSummary, setNewsSpokenSummary] = useState<string>('');
  const [newsLastUpdated, setNewsLastUpdated] = useState<string>('');
  const [isLoadingNews, setIsLoadingNews] = useState<boolean>(false);
  const newsReqIdRef = useRef<number>(0);

  useEffect(() => {
    if (latestResearchResult) {
      setCurrentResult(latestResearchResult);
    }
  }, [latestResearchResult]);

  useEffect(() => {
    if (liveTranscript && liveTranscript.trim()) {
      setQueryInput(liveTranscript);
    }
  }, [liveTranscript]);

  const progressLabels = [
    'Connecting to Gemini & Google Search Grounding...',
    'Searching live web sources & verifying publication dates...',
    'Cross-checking facts, technical details & viewpoints...',
    'Formatting structured answer in ' + settings.language + '...',
  ];

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!isSearching) {
      setProgressStep(0);
      return;
    }
    const interval = setInterval(() => {
      setProgressStep((prev) => (prev < 3 ? prev + 1 : prev));
    }, 850);
    return () => clearInterval(interval);
  }, [isSearching]);

  const fetchCategoryNews = async (categoryName: string, autoSpeak = false) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOffline(true);
      return;
    }
    const reqId = ++newsReqIdRef.current;
    setIsLoadingNews(true);
    setResearchError('');
    try {
      const res = await fetch(
        `/api/news?category=${encodeURIComponent(categoryName)}&language=${encodeURIComponent(
          settings.language
        )}&nickname=${encodeURIComponent(settings.nickname)}`
      );
      const data = await res.json().catch(() => ({}));
      if (reqId !== newsReqIdRef.current) return;
      if (!res.ok) {
        setResearchError(String(data?.error || 'Live news could not be loaded right now.'));
        return;
      }
      if (Array.isArray(data.articles)) {
        setNewsArticles(data.articles);
        setNewsSpokenSummary(data.spokenSummary || '');
        setNewsLastUpdated(data.lastUpdated || new Date().toLocaleTimeString());
        if (autoSpeak && data.spokenSummary) {
          speakText(data.spokenSummary, false);
        }
      }
    } catch {
      if (reqId === newsReqIdRef.current) {
        setResearchError('Live news feed connection failed. Please try again.');
      }
    } finally {
      if (reqId === newsReqIdRef.current) {
        setIsLoadingNews(false);
      }
    }
  };

  useEffect(() => {
    if (activeTab === 'news') {
      void fetchCategoryNews(selectedCategory, false);
    }
  }, [activeTab, selectedCategory]);

  const executeSearchOrResearch = async (
    targetQuery: string,
    targetMode: 'search' | 'news' | 'deep_research' = activeTab,
    targetCategory: string = selectedCategory,
    autoSpeak = true
  ) => {
    const trimmed = targetQuery.trim();
    if (!trimmed && targetMode !== 'news') return;

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOffline(true);
      speakText(
        'Boss, abhi aapka internet connection offline hai. Live Google Search ke liye kripya internet on karein.',
        false
      );
      return;
    }

    setIsSearching(true);
    setProgressStep(0);
    setResearchError('');

    try {
      const response = await fetch('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: trimmed || `${targetCategory} ki latest news batao`,
          mode: targetMode,
          category: targetCategory,
          history: researchContext,
          nickname: settings.nickname,
          language: settings.language,
        }),
      });

      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || (!data?.summary && !data?.detailedExplanation)) {
        const msg = String(data?.message || data?.error || 'Live search returned an invalid response.');
        setResearchError(msg);
        return;
      }

      setCurrentResult(data as GroundingInfo);
      setLatestResearchResult(data as GroundingInfo);

      setResearchContext((prev) => [
        ...prev.slice(-6),
        { role: 'user', content: trimmed },
        { role: 'assistant', content: data.summary || data.detailedExplanation },
      ]);

      if (autoSpeak && data.summary) {
        speakText(data.summary, false);
      }
    } catch {
      setResearchError('Live search server se sampark nahi ho paya. Kripya dobara koshish karein.');
      speakText(
        'Boss, live search server se sampark nahi ho paya. Kripya dobara koshish karein.',
        false
      );
    } finally {
      setIsSearching(false);
    }
  };

  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      void executeSearchOrResearch(initialQuery, initialTab, initialCategory, true);
    }
  }, []);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!queryInput.trim()) return;
    const modeToUse = activeTab === 'deep_research' ? 'deep_research' : 'search';
    void executeSearchOrResearch(queryInput, modeToUse, selectedCategory, true);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-zinc-950/75 backdrop-blur-xs">
      <div className="bg-[#faf8f5] dark:bg-[#09090b] border border-[var(--stonic-border)] rounded-3xl max-w-2xl w-full h-[90vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 flex items-center justify-center text-[#c85a32] dark:text-[#e07148]">
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-editorial font-bold text-base sm:text-lg text-zinc-900 dark:text-zinc-50">
                {companionName} Search &amp; Research
              </h3>
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Google Search Grounding · Live News · Deep Research
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Research"
            className="min-w-[44px] min-h-[44px] rounded-xl flex items-center justify-center hover:bg-[#f3efe8] dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher */}
        <div className="px-4 py-2 border-b border-[var(--stonic-border)] flex gap-2 bg-white dark:bg-zinc-900 overflow-x-auto stonic-scroll">
          {[
            { id: 'search' as const, label: 'Web Search', icon: Search },
            { id: 'news' as const, label: 'Live News', icon: Newspaper },
            { id: 'deep_research' as const, label: 'Deep Research', icon: BookOpen },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition border ${
                  active
                    ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                    : 'bg-[#f3efe8] dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-[var(--stonic-border)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        <form
          onSubmit={handleFormSubmit}
          className="p-3 border-b border-[var(--stonic-border)] bg-white dark:bg-zinc-900 flex items-center gap-2"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder={
                activeTab === 'deep_research'
                  ? 'Enter topic for Beginner-to-Advanced Deep Research...'
                  : activeTab === 'news'
                  ? 'Search specific news (e.g. Odisha, ISRO, Sensex)...'
                  : 'Ask anything live (news, weather, facts)...'
              }
              className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-transparent focus:border-[#c85a32] text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 outline-none"
            />
          </div>

          <button
            type="button"
            onClick={isContinuousActive || isListening ? stopVoiceListening : startVoiceListening}
            aria-label="Toggle voice input"
            className={`min-w-[44px] min-h-[44px] rounded-xl border flex items-center justify-center transition shrink-0 ${
              isContinuousActive || isListening
                ? 'bg-rose-600 text-white border-rose-600'
                : 'bg-[#f3efe8] dark:bg-zinc-800 text-[#c85a32] dark:text-[#e07148] border-[var(--stonic-border)]'
            }`}
          >
            <Mic className="w-4 h-4" />
          </button>

          <button
            type="submit"
            disabled={isSearching || !queryInput.trim()}
            className="min-h-[44px] px-4 rounded-xl bg-[#c85a32] hover:bg-[#b24b26] dark:bg-[#e07148] disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 transition"
          >
            {isSearching ? (
              <RefreshCw className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>{activeTab === 'deep_research' ? 'Research' : 'Search'}</span>
          </button>
        </form>

        {isOffline && (
          <div className="px-4 py-2.5 bg-rose-50 dark:bg-rose-950/60 border-b border-rose-200 dark:border-rose-800 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>
              Internet connection unavailable. Live web search requires an active connection.
            </span>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-4 stonic-scroll">
          {researchError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-800 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{researchError}</span>
            </div>
          )}

          {!isSearching && activeTab !== 'news' && (
            <div className="flex gap-1.5 overflow-x-auto pb-1 stonic-scroll">
              {QUICK_RESEARCH_PROMPTS.map((item, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setQueryInput(item.query);
                    if (item.mode === 'news') {
                      setActiveTab('news');
                      setSelectedCategory(item.category || 'India');
                    } else {
                      setActiveTab(item.mode);
                      void executeSearchOrResearch(item.query, item.mode, item.category || 'India', true);
                    }
                  }}
                  className="min-h-[36px] px-3 rounded-xl whitespace-nowrap text-xs bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:border-[#c85a32] border border-[var(--stonic-border)] transition"
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}

          {isSearching && (
            <div className="p-5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-3">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-[#c85a32] dark:text-[#e07148] font-semibold">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>
                    {activeTab === 'deep_research'
                      ? `${companionName} Deep Research in Progress...`
                      : 'Searching Live Web...'}
                  </span>
                </div>
                <span className="font-mono-tabular text-zinc-500">Step {progressStep + 1} / 4</span>
              </div>

              <div className="w-full bg-[#f3efe8] dark:bg-zinc-800 h-2 rounded-full overflow-hidden">
                <div
                  className="bg-[#c85a32] dark:bg-[#e07148] h-full rounded-full transition-all duration-500"
                  style={{ width: `${((progressStep + 1) / 4) * 100}%` }}
                />
              </div>

              <div className="space-y-1.5 pt-1">
                {progressLabels.map((lbl, i) => (
                  <div
                    key={i}
                    className={`flex items-center gap-2 text-xs ${
                      i <= progressStep
                        ? 'text-zinc-900 dark:text-zinc-100 font-medium'
                        : 'text-zinc-400 dark:text-zinc-600'
                    }`}
                  >
                    <CheckCircle2
                      className={`w-3.5 h-3.5 ${
                        i < progressStep
                          ? 'text-emerald-500'
                          : i === progressStep
                          ? 'text-[#c85a32] dark:text-[#e07148]'
                          : 'text-zinc-300 dark:text-zinc-700'
                      }`}
                    />
                    <span>{lbl}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 2: NEWS */}
          {activeTab === 'news' && !isSearching && (
            <div className="space-y-4">
              <div className="flex gap-1.5 overflow-x-auto pb-1 stonic-scroll">
                {NEWS_CATEGORIES.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setSelectedCategory(cat.id)}
                    className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap border transition ${
                      selectedCategory === cat.id
                        ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                        : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border-[var(--stonic-border)]'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                      {selectedCategory} News
                    </span>
                    {newsLastUpdated && (
                      <span className="text-zinc-500 dark:text-zinc-400 flex items-center gap-1">
                        <Clock className="w-3 h-3" /> {newsLastUpdated}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                    {newsSpokenSummary || `Fetching latest verified ${selectedCategory} headlines...`}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      isSpeaking
                        ? stopSpeaking()
                        : speakText(
                            newsSpokenSummary || `${selectedCategory} ki latest news tayyar hai.`,
                            false
                          )
                    }
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    {isSpeaking ? (
                      <>
                        <VolumeX className="w-3.5 h-3.5" />
                        <span>Stop Voice</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>Listen</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void fetchCategoryNews(selectedCategory, true)}
                    title="Refresh Live News"
                    className="min-w-[40px] min-h-[40px] rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 flex items-center justify-center"
                  >
                    <RefreshCw className={`w-4 h-4 ${isLoadingNews ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>

              {isLoadingNews ? (
                <div className="py-12 text-center space-y-2">
                  <RefreshCw className="w-7 h-7 animate-spin text-[#c85a32] dark:text-[#e07148] mx-auto" />
                  <p className="text-xs text-zinc-500">
                    Fetching live {selectedCategory} headlines...
                  </p>
                </div>
              ) : newsArticles.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-[var(--stonic-border)] bg-white dark:bg-zinc-900">
                  <p className="text-xs text-zinc-500">
                    No live articles found right now. Tap refresh to try again.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {newsArticles.map((art, index) => (
                    <div
                      key={art.id}
                      className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-[#c85a32] dark:text-[#e07148]">
                          #{index + 1} · {art.source}
                        </span>
                        <span className="text-zinc-500 flex items-center gap-1">
                          <Clock className="w-3 h-3" /> {art.publishedAt}
                        </span>
                      </div>

                      <h4 className="font-editorial font-bold text-base text-zinc-900 dark:text-zinc-100 leading-snug">
                        {art.title}
                      </h4>

                      {art.summary && art.summary !== art.title && (
                        <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
                          {art.summary}
                        </p>
                      )}

                      <div className="pt-1 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => speakText(`${art.source} ki khabar: ${art.title}`, false)}
                            className="text-xs font-medium text-zinc-600 dark:text-zinc-400 hover:text-[#c85a32] flex items-center gap-1"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                            <span>Listen</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab('deep_research');
                              setQueryInput(art.title);
                              void executeSearchOrResearch(
                                `${art.title} par full research karo`,
                                'deep_research',
                                selectedCategory,
                                true
                              );
                            }}
                            className="text-xs font-medium text-[#c85a32] dark:text-[#e07148] hover:underline flex items-center gap-1"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Deep Research</span>
                          </button>
                        </div>

                        <a
                          href={art.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-semibold text-[#c85a32] dark:text-[#e07148] hover:underline flex items-center gap-1"
                        >
                          <span>Read Article</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 1 & TAB 3: RESULTS */}
          {activeTab !== 'news' && !isSearching && currentResult && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs">
                <div className="flex items-center gap-2 font-semibold">
                  {currentResult.isLiveGrounded ? (
                    <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <ShieldCheck className="w-4 h-4" />
                      <span>Google Search Grounded</span>
                    </span>
                  ) : (
                    <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      <AlertTriangle className="w-4 h-4" />
                      <span>General Knowledge</span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-zinc-500">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{currentResult.lastUpdated}</span>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                    Summary ({settings.language})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      isSpeaking
                        ? stopSpeaking()
                        : speakText(currentResult.summary || currentResult.detailedExplanation, false)
                    }
                    className="min-h-[36px] px-3 rounded-xl bg-[#c85a32] dark:bg-[#e07148] text-white text-xs font-semibold flex items-center gap-1.5"
                  >
                    {isSpeaking ? (
                      <>
                        <VolumeX className="w-3.5 h-3.5" />
                        <span>Stop</span>
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" />
                        <span>Speak</span>
                      </>
                    )}
                  </button>
                </div>
                <p className="text-xs sm:text-sm font-medium text-zinc-900 dark:text-zinc-100 leading-relaxed">
                  {currentResult.summary}
                </p>
              </div>

              <div className="p-4 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Detailed Analysis
                </p>
                <p className="text-xs sm:text-sm text-zinc-700 dark:text-zinc-200 whitespace-pre-wrap leading-relaxed">
                  {currentResult.detailedExplanation}
                </p>
              </div>

              {currentResult.researchBreakdown && (
                <div className="space-y-3">
                  <div className="flex items-center gap-1.5 text-sm font-editorial font-bold text-zinc-900 dark:text-zinc-100 px-1">
                    <Layers className="w-4 h-4 text-[#c85a32] dark:text-[#e07148]" />
                    <span>Deep Research Breakdown</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {currentResult.researchBreakdown.beginnerExplanation && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Beginner Overview
                        </p>
                        <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                          {currentResult.researchBreakdown.beginnerExplanation}
                        </p>
                      </div>
                    )}

                    {currentResult.researchBreakdown.advancedExplanation && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                          Technical Depth
                        </p>
                        <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                          {currentResult.researchBreakdown.advancedExplanation}
                        </p>
                      </div>
                    )}
                  </div>

                  {currentResult.researchBreakdown.backgroundContext && (
                    <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                        Background &amp; Context
                      </p>
                      <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                        {currentResult.researchBreakdown.backgroundContext}
                      </p>
                    </div>
                  )}

                  {currentResult.researchBreakdown.factsAndTechnicalDetails &&
                    currentResult.researchBreakdown.factsAndTechnicalDetails.length > 0 && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
                          Key Facts &amp; Details
                        </p>
                        <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-200 list-disc list-inside">
                          {currentResult.researchBreakdown.factsAndTechnicalDetails.map((fact, idx) => (
                            <li key={idx} className="leading-relaxed">
                              {fact}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {currentResult.researchBreakdown.viewpointsComparison && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                          Viewpoints Comparison
                        </p>
                        <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                          {currentResult.researchBreakdown.viewpointsComparison}
                        </p>
                      </div>
                    )}

                    {currentResult.researchBreakdown.uncertainOrDisputed && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          Uncertain / Disputed
                        </p>
                        <p className="text-xs text-zinc-700 dark:text-zinc-200 leading-relaxed">
                          {currentResult.researchBreakdown.uncertainOrDisputed}
                        </p>
                      </div>
                    )}
                  </div>

                  {currentResult.researchBreakdown.practicalExamples &&
                    currentResult.researchBreakdown.practicalExamples.length > 0 && (
                      <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] space-y-1.5">
                        <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                          Practical Examples
                        </p>
                        <ul className="space-y-1 text-xs text-zinc-700 dark:text-zinc-200 list-disc list-inside">
                          {currentResult.researchBreakdown.practicalExamples.map((ex, idx) => (
                            <li key={idx}>{ex}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                </div>
              )}

              {/* Sources */}
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 px-1">
                  Verified Sources ({currentResult.sources?.length || 0})
                </p>

                {!currentResult.sources || currentResult.sources.length === 0 ? (
                  <div className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] text-xs text-zinc-500">
                    No external links returned for this response.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {currentResult.sources.map((src, idx) => (
                      <a
                        key={idx}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-3 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] hover:border-[#c85a32] transition group flex flex-col justify-between gap-2"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1 text-[10px]">
                            <span className="font-mono-tabular font-semibold text-[#c85a32] dark:text-[#e07148] truncate">
                              [{idx + 1}] {src.source || 'Web Source'}
                            </span>
                            {src.publishedAt && (
                              <span className="text-zinc-400 shrink-0">{src.publishedAt}</span>
                            )}
                          </div>
                          <h5 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 line-clamp-2">
                            {src.title}
                          </h5>
                          {src.snippet && (
                            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">
                              {src.snippet}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-between text-[10px] text-[#c85a32] dark:text-[#e07148] pt-1 border-t border-[var(--stonic-border)]">
                          <span className="truncate max-w-[85%]">{src.url}</span>
                          <ExternalLink className="w-3 h-3 shrink-0" />
                        </div>
                      </a>
                    ))}
                  </div>
                )}
              </div>

              {currentResult.relatedQuestions && currentResult.relatedQuestions.length > 0 && (
                <div className="space-y-2 pt-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center gap-1 px-1">
                    <HelpCircle className="w-3.5 h-3.5" />
                    <span>Follow-up Questions</span>
                  </p>
                  <div className="space-y-1.5">
                    {currentResult.relatedQuestions.map((rq, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setQueryInput(rq);
                          void executeSearchOrResearch(rq, activeTab, selectedCategory, true);
                        }}
                        className="w-full min-h-[44px] p-3 rounded-2xl bg-white dark:bg-zinc-900 hover:border-[#c85a32] border border-[var(--stonic-border)] text-left text-xs text-zinc-800 dark:text-zinc-200 flex items-center justify-between gap-2 transition"
                      >
                        <span>{rq}</span>
                        <ArrowRight className="w-4 h-4 text-zinc-400 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab !== 'news' && !isSearching && !currentResult && (
            <div className="py-10 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-white dark:bg-zinc-900 border border-[var(--stonic-border)] flex items-center justify-center mx-auto text-[#c85a32] dark:text-[#e07148]">
                <Globe className="w-7 h-7" />
              </div>
              <div className="max-w-md mx-auto space-y-1">
                <h4 className="font-editorial font-bold text-lg text-zinc-900 dark:text-zinc-100">
                  Live Web Search &amp; Deep Research
                </h4>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Ask for verified facts, live India &amp; Odisha news, or structured Deep Research with clickable citations.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
