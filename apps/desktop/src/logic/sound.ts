let context: AudioContext | undefined;

/** Two soft notes, made on the spot. Silent if the system will not play audio. */
export async function chime(): Promise<void> {
  try {
    context ??= new AudioContext();
    if (context.state === "suspended") await context.resume();
    const start = context.currentTime + 0.02;
    for (const [i, frequency] of [523.25, 783.99].entries()) {
      const tone = context.createOscillator();
      const level = context.createGain();
      const at = start + i * 0.13;
      tone.type = "sine";
      tone.frequency.value = frequency;
      level.gain.setValueAtTime(0, at);
      level.gain.linearRampToValueAtTime(0.07, at + 0.02);
      level.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
      tone.connect(level).connect(context.destination);
      tone.start(at);
      tone.stop(at + 0.55);
    }
  } catch {
    // A missing sound must never get in the way of the request itself.
  }
}
