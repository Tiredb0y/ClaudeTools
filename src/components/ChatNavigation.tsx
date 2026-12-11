import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const ChatNavigationContext = createContext<{
  open: boolean;
  toggle: () => void;
  close: () => void;
  show: () => void;
  container: HTMLDivElement | null;
}>({ open: false, toggle: () => {}, close: () => {}, show: () => {}, container: null });

export const useChatNavigation = () => useContext(ChatNavigationContext);

/** Keep each runtime mounted in its own pane while placing only its active library in the drawer. */
export function ChatDrawerContent({ children, active = true }: { children: ReactNode; active?: boolean }) {
  const { container } = useChatNavigation();
  return active && container ? createPortal(children, container) : null;
}
