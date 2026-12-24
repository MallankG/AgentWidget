const PATHS = {
  needs_you: "M8 2.5v7M8 13.2v.1",
  error: "M4 4l8 8M12 4l-8 8",
  done: "M3 8.5l3.3 3.3L13 5",
  working: "M3 8h.1M8 8h.1M13 8h.1",
  idle: "M5 3.5v9M11 3.5v9",
  unknown: "M5.5 6a2.5 2.5 0 1 1 3.6 2.2C8.3 8.6 8 9 8 10M8 13.2v.1",
  close: "M4 4l8 8M12 4l-8 8",
  previous: "M10 3L5 8l5 5",
  next: "M6 3l5 5-5 5",
  down: "M3 6l5 5 5-5",
  warning: "M8 2.5L14.5 13.5H1.5ZM8 6.5v3M8 11.6v.1",
  muted: "M6.5 4A3.5 3.5 0 0 1 11.5 7.5V9M4.5 7v1.5L3 11.5h8.5M7 14h2M2.5 2.5l11 11",
  gear: "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4",
  lock: "M4 7.5h8v6H4ZM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} strokeWidth={name === "working" ? 3 : undefined} />
    </svg>
  );
}
