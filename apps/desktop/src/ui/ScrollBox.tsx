import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon.tsx";

/** Shows everything, scrolling when long, and says clearly when there is more below. */
export function ScrollBox({ label, children }: { label: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const [scrolls, setScrolls] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const check = () => {
      setScrolls(el.scrollHeight - el.clientHeight > 1);
      setMore(el.scrollHeight - el.clientHeight - el.scrollTop > 4);
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const watch = new ResizeObserver(check);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => { el.removeEventListener("scroll", check); watch.disconnect(); };
  }, []);

  return (
    <div className="scroll">
      <div ref={box} className="scroll-box" role="region" aria-label={label} tabIndex={scrolls ? 0 : undefined}>
        <div className="scroll-content">{children}</div>
      </div>
      {more && (
        <button type="button" className="scroll-more"
          onClick={() => box.current?.scrollBy({ top: box.current.clientHeight * 0.85 })}>
          <Icon name="down" size={12} />Scroll for more
        </button>
      )}
    </div>
  );
}
