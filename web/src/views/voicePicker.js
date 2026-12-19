// The voice dropdown used when adding a book and when changing a book's voice.
import { DEFAULT_VOICE, catalog, formatMB } from "../lib/catalog.js";
import { isFakeEnabled, kokoroBuild } from "../lib/engines.js";
import * as generator from "../lib/generator.js";
import { getSetting } from "../lib/store.js";
import { esc } from "../ui.js";

function label(voice) {
  return `${voice.name} (${voice.gender}, ${voice.accent})`;
}

/** Fill a <select> with every voice, installed ones first. */
export async function fillVoiceSelect(select, preferred) {
  const installed = generator.getState().installed ?? (await generator.refreshInstalled());
  const build = await kokoroBuild();
  const voices = catalog({ includeFake: isFakeEnabled() });
  const ready = voices.filter((v) => installed.has(v.id));
  const piper = voices.filter((v) => v.engine === "piper" && !installed.has(v.id));
  const kokoro = voices.filter((v) => v.engine === "kokoro" && !installed.has(v.id));
  const fake = voices.filter((v) => v.engine === "fake" && !installed.has(v.id));
  const option = (v) => `<option value="${esc(v.id)}">${esc(label(v))}</option>`;
  const groups = [];
  if (ready.length) groups.push(`<optgroup label="On this device">${ready.map(option).join("")}</optgroup>`);
  if (kokoro.length) {
    groups.push(
      `<optgroup label="Kokoro, natural (one ${formatMB(build.sizeBytes)} download for all)">${kokoro.map(option).join("")}</optgroup>`,
    );
  }
  if (piper.length) {
    groups.push(
      `<optgroup label="Piper, fast (each voice downloads once)">${piper
        .map((v) => `<option value="${esc(v.id)}">${esc(label(v))}, ${formatMB(v.sizeBytes)}</option>`)
        .join("")}</optgroup>`,
    );
  }
  if (fake.length) groups.push(`<optgroup label="Testing">${fake.map(option).join("")}</optgroup>`);
  // Look this up before filling the list: setting the choice after another await
  // could overwrite a voice picked in the meantime.
  const last = preferred ?? (await getSetting("lastVoice"));
  const pick = [last, ready[0]?.id, DEFAULT_VOICE].find((id) => id && voices.some((v) => v.id === id));
  select.innerHTML = groups.join("");
  select.value = pick;
  return { installed, build, voices };
}

/** One line under the dropdown explaining what happens with this voice. */
export function voiceHint(voiceId, { installed, build, voices }) {
  const voice = voices.find((v) => v.id === voiceId);
  if (!voice) return "";
  const parts = [voice.quality.replace(/ · /g, ", ")];
  if (voice.engine === "fake") return parts[0];
  if (!installed.has(voiceId)) {
    const size = voice.engine === "kokoro" ? build.sizeBytes : voice.sizeBytes;
    if (size) parts.push(`Downloads once (${formatMB(size)}), then works offline.`);
  }
  if (voice.engine === "kokoro") parts.push("On a phone it can make chapters slower than you listen to them; Piper keeps up easily.");
  return parts.join(". ").replace(/\.\./g, ".");
}
