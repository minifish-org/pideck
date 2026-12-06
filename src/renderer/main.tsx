import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@primer/primitives/dist/css/functional/themes/dark.css';
import '@primer/primitives/dist/css/functional/themes/light.css';
import { App } from './App';
import { initializeAppearance } from './appearance';
import { flushDraftImages } from './preferences';
import { RecoveryBoundary, RecoveryScreen } from './RecoveryBoundary';
import './app.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing renderer root');
const application = createRoot(root);
try {
  await initializeAppearance();
  window.pideck.onEvent(event => {
    if (event.type !== 'desktop:flush-drafts') return;
    const acknowledge = (saved: boolean) => window.pideck.invoke('desktop:drafts-flushed', { requestId: event.requestId, saved });
    void flushDraftImages().then(() => acknowledge(true), () => acknowledge(false)).catch(() => {});
  });
  application.render(<StrictMode><RecoveryBoundary><App /></RecoveryBoundary></StrictMode>);
} catch {
  application.render(<RecoveryScreen />);
}
