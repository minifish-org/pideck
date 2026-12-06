/** @jsxImportSource . */
import type { ChatImage } from '../shared/api';
import { canAddDraftImages, draftImagesBusy } from './draft-attachments';
import type { Draft } from './draft';
import { Button, Column, Image } from './jsx-runtime';

type ImageItem = ChatImage & { name?: string };

export function DraftAttachmentList({ images, queued, disabled, listKey, onRemove }: {
  images: ImageItem[];
  queued?: boolean;
  disabled?: boolean;
  listKey?: string;
  onRemove?: (index: number) => void;
}) {
  if (!images.length) return null;
  return <Column attachments={{ group: 'list', label: queued ? 'Queued message attachments' : 'Message attachments' }}>
    {images.map((image, index) => {
      const alt = `Attached image ${index + 1}`;
      return <Column key={`${listKey ?? 'draft'}/${index}`} attachments={{ group: 'item' }}>
        <Image image={image} alt={alt} attachmentName={image.name ?? alt} />
        {onRemove && <Button label={`Remove attached image ${index + 1}`}
          attachmentAction="remove" disabled={disabled} onPress={() => onRemove(index)} />}
      </Column>;
    })}
  </Column>;
}

export function ChooseAttachments({ draft, supported, ready = true, onChoose }: {
  draft: Draft;
  supported: boolean;
  ready?: boolean;
  onChoose: () => void;
}) {
  if (!supported || draft.queueEdit) return null;
  return <Button label="Attach images" attachmentAction="choose"
    disabled={!ready || draftImagesBusy(draft) || !canAddDraftImages(draft, supported)} onPress={onChoose} />;
}

export function ManageAttachments({ draft, supported, onManage }: {
  draft: Draft;
  supported: boolean;
  onManage: () => void;
}) {
  if (draft.queueEdit || !draft.attachments.length && !draft.imagesUnavailable && !supported) return null;
  const count = draft.attachments.length;
  const label = draft.reading ? 'Opening draft images…' : draft.imagesUnavailable ? 'Restore draft images'
    : count ? `Draft images (${count})` : 'Attach images';
  return <Button label={label} attachmentAction="manage" disabled={draftImagesBusy(draft)} onPress={onManage} />;
}

export function AttachmentRecovery({ draft, focusRequest, onRestore, onDiscard }: {
  draft: Draft;
  focusRequest?: number;
  onRestore: () => void;
  onDiscard: () => void;
}) {
  if (!draft.imagesUnavailable) return null;
  const disabled = draftImagesBusy(draft);
  return <Column attachments={{ group: 'recovery' }} gap={1}>
    <Button label="Retry images" attachmentAction="restore" disabled={disabled} focusRequest={focusRequest} onPress={onRestore} />
    <Button label="Discard images" attachmentAction="discard" disabled={disabled} onPress={onDiscard} />
  </Column>;
}
