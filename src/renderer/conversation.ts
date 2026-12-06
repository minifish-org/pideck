import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { ChatGap } from '../shared/api';
import { emptyConversation, watchConversation } from '../ui/conversation';
import type { ReadingPosition } from './preferences';

export { readableError } from '../ui/conversation';

export function useConversation(
  { projectId, sessionId }: { projectId: string; sessionId?: string },
  readingPosition: RefObject<ReadingPosition | undefined>,
) {
  const [conversation, setConversation] = useState(emptyConversation);
  const active = useRef<ReturnType<typeof watchConversation> | undefined>(undefined);

  useEffect(() => {
    if (!sessionId) return;
    const watch = watchConversation(window.pideck, { projectId, sessionId }, () => readingPosition.current?.entryId, setConversation);
    active.current = watch;
    return () => {
      active.current = undefined;
      watch.dispose();
    };
  }, [projectId, sessionId, readingPosition]);

  async function loadEarlier(gap?: ChatGap) {
    if (!active.current) throw new Error('Reconnect to load conversation history.');
    await active.current.loadEarlier(gap);
  }

  async function retry() {
    await active.current?.retry();
  }

  return { ...conversation, loadEarlier, retry };
}
