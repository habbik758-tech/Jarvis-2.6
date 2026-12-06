import React, { useState } from 'react';
import {
  Mic,
  Camera,
  Eye,
  MessageSquare,
  ListOrdered,
  Info,
  Languages,
  Search,
  Clock,
  ChevronRight,
  Sparkles,
  Briefcase,
  Brain,
  Radio,
  MapPin,
  Calendar,
  Battery,
  Zap,
  RefreshCw,
  Globe,
} from 'lucide-react';
import { FEATURES_LIST } from '../data/featuresData';
import { FeatureItem } from '../types';
import { useAssistant } from '../context/AssistantContext';

interface FeaturesScreenProps {
  onOpenVoiceModal: () => void;
}

export const FeaturesScreen: React.FC<FeaturesScreenProps> = ({ onOpenVoiceModal }) => {
  const {
    openModal,
    openVisualDrawer,
    batteryLevel,
    isCharging,
    locationInfo,
    locationLoading,
    refreshLocation,
    settings,
  } = useAssistant();
  const [filterCategory, setFilterCategory] = useState<string>('ALL');

  const today = new Date();
  const dayName = today.toLocaleDateString('en-US', { weekday: 'long' });
  const formattedDate = today.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });

  const getIcon = (name: string) => {
    switch (name) {
      case 'Mic':
        return Mic;
      case 'Camera':
        return Camera;
      case 'Eye':
        return Eye;
      case 'MessageSquare':
        return MessageSquare;
      case 'ListOrdered':
        return ListOrdered;
      case 'Info':
        return Info;
      case 'Languages':
        return Languages;
      case 'Search':
        return Search;
      case 'Clock':
        return Clock;
      case 'Sparkles':
        return Sparkles;
      case 'Briefcase':
        return Briefcase;
      case 'Brain':
        return Brain;
      case 'Radio':
        return Radio;
      default:
        return Info;
    }
  };

  const handleFeatureClick = (feature: FeatureItem) => {
    switch (feature.id) {
      case 'voice-assistant':
      case 'multilingual-translation':
      case 'clip-ears':
        onOpenVoiceModal();
        break;
      case 'camera-selfie':
        openModal('camera', { mode: 'selfie' });
        break;
      case 'realtime-scene':
        openModal('camera', { mode: 'photo' });
        break;
      case 'whatsapp-chat-call':
        openModal('whatsapp');
        break;
      case 'personal-memory-brain':
        openModal('memory-brain');
        break;
      case 'soul-memory':
        openModal('memory-brain', { autoReflect: true });
        break;
      case 'reminders-and-timer':
        openModal('reminders');
        break;
      case 'google-web-search':
        openModal('research', { tab: 'search' });
        break;
      case 'live-news-intelligence':
        openModal('research', { tab: 'news', category: 'India' });
        break;
      case 'deep-research-mode':
        openModal('research', { tab: 'deep_research' });
        break;
      case 'visual-hub':
        openVisualDrawer();
        break;
      case 'work-desk':
        openModal('work-desk');
        break;
      default:
        onOpenVoiceModal();
        break;
    }
  };

  const categories = ['ALL', 'CORE', 'VISION', 'MEDIA', 'UTILITY', 'SOCIAL'];

  const filteredFeatures =
    filterCategory === 'ALL'
      ? FEATURES_LIST
      : FEATURES_LIST.filter((f) => f.category === filterCategory);

  const companionName = 'J.A.R.V.I.S';

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-5 pb-8 space-y-6">
      {/* Page Heading */}
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-500 dark:text-zinc-400">
          Explore
        </p>
        <h2 className="text-2xl sm:text-3xl font-editorial font-bold text-zinc-900 dark:text-zinc-50">
          Context, Search &amp; Tools
        </h2>
      </div>

      {/* Live Location, Weather & Date Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="md:col-span-2 stonic-surface rounded-2xl p-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
              <MapPin className="w-3.5 h-3.5" />
              <span>Weather &amp; Location</span>
            </div>
            <h3 className="font-editorial font-bold text-xl text-zinc-900 dark:text-zinc-100 truncate">
              {locationInfo.city || 'Location unavailable'}
            </h3>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">
              {locationInfo.state} · {locationInfo.temp} · {locationInfo.condition}
            </p>
          </div>

          <button
            type="button"
            onClick={refreshLocation}
            disabled={locationLoading}
            title="Refresh GPS & Weather"
            aria-label="Refresh Location and Weather"
            className="min-w-[44px] min-h-[44px] rounded-xl bg-[#f3efe8] dark:bg-zinc-800 border border-[var(--stonic-border)] text-zinc-700 dark:text-zinc-200 hover:text-[#c85a32] flex items-center justify-center transition disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${locationLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="stonic-surface rounded-2xl p-4 flex items-center justify-between md:flex-col md:items-start md:justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#c85a32] dark:text-[#e07148]">
            <Calendar className="w-3.5 h-3.5" />
            <span>{dayName}</span>
          </div>
          <div>
            <p className="font-editorial font-bold text-xl text-zinc-900 dark:text-zinc-100">
              {formattedDate}
            </p>
            {batteryLevel !== null && (
              <p className="font-mono-tabular text-[11px] text-zinc-500 dark:text-zinc-400 flex items-center gap-1 mt-0.5">
                {isCharging ? <Zap className="w-3 h-3" /> : <Battery className="w-3 h-3" />}
                <span>
                  {batteryLevel}%{isCharging ? ' Charging' : ''}
                </span>
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Primary Multimodal Launchers */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => openModal('research', { tab: 'search' })}
          className="stonic-surface min-h-[72px] p-4 rounded-2xl text-left flex items-center justify-between gap-3 hover:border-[#c85a32]/60 dark:hover:border-[#e07148]/60 transition"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Globe className="w-5 h-5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Web &amp; News
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Search &amp; Deep Research
              </p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => openModal('camera', { mode: 'photo' })}
          className="stonic-surface min-h-[72px] p-4 rounded-2xl text-left flex items-center justify-between gap-3 hover:border-[#c85a32]/60 dark:hover:border-[#e07148]/60 transition"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Camera className="w-5 h-5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Camera Vision
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Analyze scenes &amp; docs
              </p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => openVisualDrawer()}
          className="stonic-surface min-h-[72px] p-4 rounded-2xl text-left flex items-center justify-between gap-3 hover:border-[#c85a32]/60 dark:hover:border-[#e07148]/60 transition"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Sparkles className="w-5 h-5 text-[#c85a32] dark:text-[#e07148] shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                Visual Drawer
              </p>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                Draw interactive tools
              </p>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-zinc-400 shrink-0" />
        </button>
      </div>

      {/* Capabilities Directory */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            All {companionName} Capabilities
          </h3>

          <div className="flex gap-1.5 overflow-x-auto pb-1 stonic-scroll">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setFilterCategory(cat)}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-medium whitespace-nowrap border transition ${
                  filterCategory === cat
                    ? 'bg-[#c85a32] dark:bg-[#e07148] text-white border-transparent'
                    : 'bg-white dark:bg-zinc-900 text-zinc-600 dark:text-zinc-300 border-[var(--stonic-border)] hover:bg-[#f3efe8] dark:hover:bg-zinc-800'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {filteredFeatures.map((feature) => {
            const Icon = getIcon(feature.iconName);

            return (
              <button
                key={feature.id}
                type="button"
                onClick={() => handleFeatureClick(feature)}
                className="stonic-surface min-h-[72px] p-4 rounded-2xl flex items-center justify-between gap-3 text-left hover:border-[#c85a32]/50 dark:hover:border-[#e07148]/50 transition group"
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <div className="w-10 h-10 shrink-0 rounded-xl bg-[#f3efe8] dark:bg-zinc-800 flex items-center justify-center text-[#c85a32] dark:text-[#e07148]">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-2">
                      <h4 className="font-semibold text-sm text-zinc-900 dark:text-zinc-100 truncate">
                        {feature.titleEn}
                      </h4>
                      <span className="text-[10px] font-mono-tabular uppercase tracking-wider text-zinc-400 shrink-0">
                        {feature.category}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400 line-clamp-2 mt-0.5">
                      {feature.description}
                    </p>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-zinc-400 group-hover:translate-x-0.5 transition shrink-0" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
