import type { DraftImage } from '../shared/api';
import { readableError } from './conversation';
import { draftImageLimitMessage, maxDraftImageEncoding, maxDraftImages } from './draft';
import type { Draft } from './draft';

type UpdateDraft = (update: (current: Draft) => Draft) => void;

type AttachmentTarget = {
  updateDraft: UpdateDraft;
  persist: (images: DraftImage[]) => Promise<string | undefined>;
};

export type AttachmentSource = {
  encodedSize?: number;
  read: (remaining: number) => Promise<DraftImage>;
};

export function canAddDraftImages(draft: Draft, supported: boolean) {
  return supported && !draft.queueEdit && !draft.imagesUnavailable && draft.attachments.length < maxDraftImages;
}

export function draftImagesBusy(draft: Draft) {
  return Boolean(draft.reading || draft.sending);
}

function encodedSize(images: DraftImage[]) {
  return images.reduce((bytes, image) => bytes + image.data.length, 0);
}

async function changeImages(target: AttachmentTarget, change: (draft: Draft) => DraftImage[] | Promise<DraftImage[]>) {
  let previous: Draft | undefined;
  target.updateDraft(draft => {
    if (draftImagesBusy(draft) || draft.queueEdit) return draft;
    previous = draft;
    return { ...draft, reading: true, error: undefined };
  });
  if (!previous) return false;
  try {
    const attachments = await change(previous);
    if (attachments.length > maxDraftImages || encodedSize(attachments) > maxDraftImageEncoding) {
      throw new Error(draftImageLimitMessage);
    }
    const attachmentsKey = await target.persist(attachments);
    target.updateDraft(draft => ({ ...draft, attachments, attachmentsKey, imagesUnavailable: undefined,
      pendingRequestId: undefined, reading: false }));
    return true;
  } catch (error) {
    target.updateDraft(draft => ({ ...draft, reading: false, error: readableError(error) }));
    return false;
  }
}

export function appendDraftImages(target: AttachmentTarget, files: AttachmentSource[]) {
  if (!files.length) return;
  return changeImages(target, async ({ attachments, imagesUnavailable }) => {
    if (imagesUnavailable) throw new Error('Restore or discard the saved images before adding new ones.');
    let remaining = maxDraftImageEncoding - encodedSize(attachments);
    if (files.length + attachments.length > maxDraftImages
      || files.reduce((total, file) => total + (file.encodedSize ?? 0), 0) > remaining) {
      throw new Error(draftImageLimitMessage);
    }
    const next = [...attachments];
    for (const file of files) {
      const image = await file.read(remaining);
      remaining -= image.data.length;
      if (remaining < 0) throw new Error(draftImageLimitMessage);
      next.push(image);
    }
    return next;
  });
}

export function removeDraftImage(target: AttachmentTarget, index: number) {
  return changeImages(target, ({ attachments }) => attachments.filter((_, current) => current !== index));
}

export function discardDraftImages(target: AttachmentTarget) {
  return changeImages(target, () => []);
}

export async function restoreDraftImages(updateDraft: UpdateDraft, read: (key: string) => Promise<DraftImage[]>) {
  let key: string | undefined;
  updateDraft(draft => {
    if (!draft.imagesUnavailable || !draft.attachmentsKey || draftImagesBusy(draft)) return draft;
    key = draft.attachmentsKey;
    return { ...draft, reading: true };
  });
  if (!key) return false;
  try {
    const attachments = await read(key);
    if (!attachments.length) throw new Error('No saved images.');
    updateDraft(draft => draft.attachmentsKey === key ? { ...draft, attachments, imagesUnavailable: undefined,
      reading: false, error: undefined } : draft);
    return true;
  } catch {
    updateDraft(draft => draft.attachmentsKey === key ? { ...draft, reading: false,
      error: 'Saved draft images could not be restored. Retry or discard them.' } : draft);
    return false;
  }
}
