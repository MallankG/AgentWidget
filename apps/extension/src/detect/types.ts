/** What a page looks like right now. "done" is not here: it needs history (see state.ts). */
export type Detected = "working" | "idle" | "unknown";

export interface Detection {
  state: Detected;
  /** Which rule decided. For tests and debugging only; never leaves the page. */
  signal: string;
}

/** Content-free facts about how the page has been changing (see monitor.ts). */
export interface Activity {
  /** Milliseconds since a reply area last changed. */
  quietMs: number;
  /** A reply area has been changing steadily for some seconds, as when text streams in. */
  growing: boolean;
}

export const STILL: Activity = { quietMs: 0, growing: false };

export interface Detector {
  /** Where replies are shown. Used only to notice changes; the text is never read. */
  replyArea: string;
  /** For sites whose Stop control can get stuck: is it shown? The quiet time restarts when it appears. */
  stopShown?(doc: Document): boolean;
  detect(doc: Document, activity: Activity): Detection;
}
