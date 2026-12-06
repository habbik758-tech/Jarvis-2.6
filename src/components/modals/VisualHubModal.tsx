import React from 'react';
import { VisualDrawerPanel } from '../VisualDrawerPanel';

interface VisualHubModalProps {
  onClose: () => void;
  initialBrief?: string;
}

export const VisualHubModal: React.FC<VisualHubModalProps> = ({
  onClose,
  initialBrief = '',
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-zinc-950/75 backdrop-blur-xs">
      <div className="border border-[var(--stonic-border)] rounded-3xl max-w-xl w-full h-[86vh] overflow-hidden shadow-2xl">
        <VisualDrawerPanel onClose={onClose} initialBrief={initialBrief} />
      </div>
    </div>
  );
};
