import type { Project, Session } from "../shared/api";
import { sessionTree } from "./session-tree";
import type { ButtonProps } from "./jsx-runtime";

export function activeItem<T extends Project | Session>(items: readonly T[] | undefined, id?: string) {
  return items?.find(item => item.id === id) ?? items?.[0];
}

export function sessionRows(sessions: readonly Session[], selected: string | undefined, select: (session: Session) => void) {
  return sessionTree(sessions).map(row => ({
    ...row,
    button: {
      label: row.session.title,
      selected: row.session.id === selected,
      variant: "session",
      onPress: () => select(row.session),
    } satisfies ButtonProps,
  }));
}
