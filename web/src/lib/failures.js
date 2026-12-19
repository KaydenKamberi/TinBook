// How the generator handles a voice engine that fails. Kept apart from
// generator.js and engines.js (which need a browser) so it can be unit-tested.

/** A call cut short on purpose (book deleted, voice removed). */
export const STOPPED = "Stopped.";
/** The watchdog's message for an engine that made no progress for minutes. */
export const STUCK_MESSAGE = "the voice got stuck.";

/** Try a failed chapter once more on a fresh engine? Not if it was stopped or already hung for minutes. */
export function worthRetrying(message) {
  return message !== STOPPED && message !== STUCK_MESSAGE;
}

/** What the listener sees when a voice can't start at all (shown with a Try again button). */
export function voiceStartMessage(message) {
  const text = String(message ?? "unknown error");
  if (/out of memory/i.test(text)) {
    return "The voice couldn't start because this device ran out of memory. Tap Try again. If that fails too, close Tinbook completely and open it again.";
  }
  if (text === STUCK_MESSAGE) return "The voice got stuck while loading.";
  return `The voice couldn't start: ${text}`;
}
