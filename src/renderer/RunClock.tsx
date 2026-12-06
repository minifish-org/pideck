import { useEffect, useState } from 'react';
import { formatRunDuration, type RunTiming } from '../ui/chat';
import { Icon } from './Icons';

export function RunClock({ startedAt, endedAt }: RunTiming) {
  const [now, setNow] = useState(() => endedAt ?? Date.now());
  useEffect(() => {
    if (endedAt !== undefined) return;
    const update = () => setNow(Date.now());
    const visible = () => { if (document.visibilityState === 'visible') update(); };
    update();
    const interval = window.setInterval(update, 1_000);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [startedAt, endedAt]);

  const elapsed = formatRunDuration({ startedAt, endedAt }, now);
  return <span className="run-clock" role="timer" aria-label="Elapsed time" aria-live="off"
    data-started-at={startedAt} data-ended-at={endedAt} title="Elapsed time">
    <Icon name="timer" width={13} height={13} /><span>{elapsed}</span>
  </span>;
}
