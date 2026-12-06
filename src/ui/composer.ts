import { draftTextLimit } from "./draft";
import { Textarea } from "./jsx-runtime";
import type { TextareaProps } from "./jsx-runtime";

export function MessageInput({
  value, queueing, editing, opening, readOnly, focusRequest, onChange, onSubmit,
}: Pick<TextareaProps, "value" | "readOnly" | "focusRequest" | "onChange" | "onSubmit"> & {
  queueing?: boolean;
  editing?: boolean;
  opening?: boolean;
}) {
  const props: TextareaProps = {
    value, maxLength: draftTextLimit(value), readOnly, focusRequest, onChange, onSubmit,
    label: editing ? "Edit queued message" : "Message Pideck",
    placeholder: editing ? opening ? "Opening queued message…" : "Edit queued message…"
      : queueing ? "Write a follow-up…" : "Message Pideck…",
  };
  return Textarea(props);
}
