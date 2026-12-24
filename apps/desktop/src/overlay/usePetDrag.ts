import { useRef, type MouseEvent, type PointerEvent } from "react";
import { useStore } from "../ui/context.tsx";

const DRAG_PX = 5;

/** A press that moves drags the window; a press that stays put is still a click. */
export function usePetDrag(onClick: () => void) {
  const { bridge } = useStore();
  const from = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  return {
    onPointerDown(e: PointerEvent) {
      dragged.current = false;
      from.current = e.button === 0 ? { x: e.screenX, y: e.screenY } : null;
    },
    onPointerMove(e: PointerEvent) {
      const start = from.current;
      if (!start || (e.buttons & 1) === 0) return;
      if (Math.hypot(e.screenX - start.x, e.screenY - start.y) < DRAG_PX) return;
      from.current = null;
      dragged.current = true;
      bridge.startDragging().catch(() => {});
    },
    onPointerUp() { from.current = null; },
    onClick(e: MouseEvent) {
      // Keyboard clicks have no count and can never be the end of a drag.
      if (dragged.current && e.detail !== 0) { dragged.current = false; return; }
      onClick();
    },
  };
}
