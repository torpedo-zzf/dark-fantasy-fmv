import React from 'react';
import { Flame, FolderOpen, Play } from 'lucide-react';

interface TitleScreenProps {
  title: string;
  hasSave: boolean;
  onStartNew: () => void;
  onContinue: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({
  title,
  hasSave,
  onStartNew,
  onContinue,
}) => {
  return (
    <div className="df-title-screen">
      <div className="df-title-vignette" />
      <div className="df-title-content">
        <div className="df-crest">
          <Flame size={22} />
        </div>
        <p className="df-kicker">DARK FANTASY INTERACTIVE FMV ENGINE</p>
        <h1 className="df-main-title">{title}</h1>
        <p className="df-title-tagline">
          灰烬熄灭之前，提灯步入沉没圣堂。每一次凝视与抉择，都将铭刻于理智与命运之中。
        </p>

        <div className="df-title-actions">
          <button
            type="button"
            className="df-brass-btn df-brass-btn-lg"
            onClick={onStartNew}
          >
            <Play size={16} />
            <span>启程 · 进入圣堂</span>
          </button>

          {hasSave && (
            <button
              type="button"
              className="df-ghost-btn df-ghost-btn-lg"
              onClick={onContinue}
            >
              <FolderOpen size={16} />
              <span>续写旧录</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
