import type { Project, Session } from "../shared/api";

export function activeItem<T extends Project | Session>(items: readonly T[] | undefined, id?: string) {
  return items?.find(item => item.id === id) ?? items?.[0];
}
