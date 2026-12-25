import { useRef, type MouseEvent } from "react";
import { useStore } from "../ui/context.tsx";

const DRAG_PX = 5;

/**
 * A press that moves drags the window; a press that stays put is still a click.
 * Mouse events, not pointer events: the system takes the mouse for the drag, so WebKit never
 * sees the button go up, and then sends no pointerdown for the next press.
 */
export function usePetDrag(onClick: () => void) {
  const { bridge } = useStore();
  const from = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  return {
    onMouseDown(e: MouseEvent) {
      dragged.current = false;
      from.current = e.button === 0 ? { x: e.screenX, y: e.screenY } : null;
    },
    onMouseMove(e: MouseEvent) {
      const start = from.current;
      if (!start || (e.buttons & 1) === 0) return;
      if (Math.hypot(e.screenX - start.x, e.screenY - start.y) < DRAG_PX) return;
      from.current = null;
      dragged.current = true;
      bridge.startDragging().catch(() => {});
    },
    onMouseUp() { from.current = null; },
    onClick(e: MouseEvent) {
      // Keyboard clicks have no count and can never be the end of a drag.
      if (dragged.current && e.detail !== 0) { dragged.current = false; return; }
      onClick();
    },
  };
}
