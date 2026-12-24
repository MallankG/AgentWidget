import type { Activity, Detection } from "./types.ts";

/** Skips elements that another layout keeps in the page but does not show. */
export function shown(el: Element): boolean {
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  // Not in jsdom. Checks display, visibility of ancestors and content-visibility in browsers.
  return typeof el.checkVisibility === "function" ? el.checkVisibility() : true;
}

export function findShown(root: ParentNode, selector: string): Element | null {
  for (const el of root.querySelectorAll(selector)) if (shown(el)) return el;
  return null;
}

/**
 * "Stop" at the start of a label, in the languages these sites are most used in.
 * This is the weakest signal. It is only a backup to the language-free ones and is only ever
 * applied to buttons inside the message box, never to the whole page.
 * Measured on the live sites by others: "Stop response", "Stop generating", "Stop streaming",
 * "停止", "停止生成". The rest are ordinary translations, not confirmed on the sites.
 */
const STOP_WORDS = [
  "stop", "stopp", "stoppen", "stoppa", "stoppe", "anhalten", "beenden", "antwort stoppen", "antwort anhalten",
  "generierung stoppen", "arrêter", "arreter", "interrompre", "detener", "parar", "interromper",
  "interrompi", "arresta", "ferma", "停止", "中止", "回答を停止", "回答の生成を停止", "生成を停止", "中断",
  "중지", "중단", "응답 중지", "생성 중지", "답변 중지", "остановить", "прекратить", "зупинити", "إيقاف", "توقف", "עצור", "रोकें",
  "durdur", "yanıtı durdur", "dừng", "ngừng", "หยุด", "zatrzymaj", "hentikan", "berhenti", "zastavit", "pysäytä", "leállítás",
];
/** Other things in a message box that can be stopped: dictation, voice mode, reading aloud. */
const NOT_GENERATION =
  /dictat|dictée|dictado|ditado|dettatura|diktat|diktier|voice|voix|voz|voce|vocal|sprach|stimme|speech|read|lecture|lectura|leitura|vorlesen|record|registra|aufnahme|enregistre|graba|grava|audio|mic|mikro|listen|音声|语音|語音|朗读|朗讀|录音|錄音|録音|読み上げ|听写|聽寫|음성|녹음|읽기|голос|запис|диктов|صوت|تسجيل|ses|kayıt/i;

export function isStopLabel(label: string | null): boolean {
  const text = (label ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (text === "" || NOT_GENERATION.test(text)) return false;
  return STOP_WORDS.some((w) => {
    if (!text.startsWith(w)) return false;
    const next = text.charAt(w.length);
    // Whole word for spaced scripts. Chinese, Japanese, Korean and Thai do not use spaces.
    return next === "" || !/\p{L}/u.test(next) || /[\u0e00-\u0e7f\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/.test(w);
  });
}

export function stopButtonByLabel(composer: Element | null): Element | null {
  if (!composer) return null;
  for (const el of composer.querySelectorAll('button, [role="button"]')) {
    if (isStopLabel(el.getAttribute("aria-label")) && shown(el)) return el;
  }
  return null;
}

/** First selector in the ranked list that finds something shown. */
export function firstSignal(doc: Document, rules: readonly (readonly [string, string])[]): string | null {
  for (const [name, selector] of rules) if (findShown(doc, selector)) return name;
  return null;
}

/** The answer when no "working" signal was found. */
export function resting(composer: Element | null, activity: Activity): Detection {
  // Not a page we know (login, error, redesign): say so rather than guess "idle".
  if (!composer) return { state: "unknown", signal: "no-composer" };
  // The message box is familiar but a reply is still being written with no signal we know. The
  // site probably renamed its Stop button. "Idle" would be wrong, so say unknown.
  if (activity.growing) return { state: "unknown", signal: "growing-without-signal" };
  return { state: "idle", signal: "composer" };
}
