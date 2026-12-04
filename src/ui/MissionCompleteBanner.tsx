import React, { useEffect } from 'react';

interface MissionCompleteBannerProps {
  title: string;
  onDismiss: () => void;
}

/**
 * GTA-inspired cinematic gold gradient "任务完成 / MISSION PASSED" banner overlay.
 */
export const MissionCompleteBanner: React.FC<MissionCompleteBannerProps> = ({
  title,
  onDismiss,
}) => {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, 2800);
    return () => window.clearTimeout(timer);
  }, [title, onDismiss]);

  return (
    <div className="df-mission-banner" role="status" onClick={onDismiss}>
      <div className="df-mission-banner-inner">
        <span className="df-mission-banner-sub">MISSION PASSED</span>
        <h2 className="df-mission-banner-title">{title}</h2>
      </div>
    </div>
  );
};
