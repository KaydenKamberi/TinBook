// Small DOM helpers shared by the views.

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const $ = (selector, root = document) => root.querySelector(selector);

export const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.9l10.2-6.5a1 1 0 0 0 0-1.8L9.5 4.6A1 1 0 0 0 8 5.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>',
  back30:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4V1L7.5 5 12 9V6a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>',
  fwd30:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4V1l4.5 4L12 9V6a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM18.5 5.6v12.8a.8.8 0 0 1-1.2.7L9 12.7a.8.8 0 0 1 0-1.4l8.3-6.4a.8.8 0 0 1 1.2.7z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM5.5 5.6v12.8a.8.8 0 0 0 1.2.7l8.3-6.4a.8.8 0 0 0 0-1.4L6.7 4.9a.8.8 0 0 0-1.2.7z"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.6 8.6 12 15l6.4-6.4 1.4 1.4L12 17.8 4.2 10z"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  list: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h2v2H4zM8 6h12v2H8zM4 11h2v2H4zM8 11h12v2H8zM4 16h2v2H4zM8 16h12v2H8z"/></svg>',
};

/** "Dostoyevsky, Fyodor" -> "Fyodor Dostoyevsky"; drops birth/death years. */
export function authorName(author) {
  const text = String(author ?? "").replace(/\s*\(.*?\)\s*$/, "").trim();
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 2 && !/\d/.test(parts[1])) return `${parts[1]} ${parts[0]}`;
  return parts[0] ?? "";
}

export function authorsLine(authors) {
  const names = (authors ?? []).map(authorName).filter(Boolean);
  if (!names.length) return "Unknown author";
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} and others`;
}

export function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function fmtDuration(seconds) {
  const minutes = Math.round((Number(seconds) || 0) / 60);
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function percent(loaded, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((loaded / total) * 100)));
}

let toastTimer = null;
export function toast(message, ms = 3200) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

let sheetClose = null;

/** Show a bottom sheet. render(el) fills it; returns a close() function. */
export function openSheet(render, { label = "Dialog", onClose } = {}) {
  closeSheet();
  const sheet = $("#sheet");
  const backdrop = $("#sheet-backdrop");
  sheet.setAttribute("aria-label", label);
  sheet.innerHTML = "";
  sheet.hidden = false;
  backdrop.hidden = false;
  const close = () => {
    sheet.hidden = true;
    backdrop.hidden = true;
    sheet.innerHTML = "";
    document.removeEventListener("keydown", onKey);
    if (sheetClose === close) sheetClose = null;
    onClose?.();
  };
  const onKey = (event) => {
    if (event.key === "Escape") close();
  };
  document.addEventListener("keydown", onKey);
  backdrop.onclick = close;
  sheetClose = close;
  render(sheet, close);
  sheet.querySelector("button, select, input, [tabindex]")?.focus({ preventScroll: true });
  return close;
}

export function closeSheet() {
  sheetClose?.();
}

export const sheetIsOpen = () => !$("#sheet").hidden;

/** Spine bars for a chapter list. */
export function spinesHtml(book, { current = -1, heardThrough = -1, making = -1 } = {}) {
  const dense = book.chapters.length > 60 ? " dense" : "";
  const bars = book.chapters
    .map((chapter, i) => {
      const classes = ["spine"];
      if (i === making) classes.push("making");
      else if (chapter.status === "skipped") classes.push("skipped");
      else if (chapter.status === "error") classes.push("error");
      else if (chapter.status === "done") classes.push(i <= heardThrough ? "heard" : "done");
      if (i === current) classes.push("current");
      return `<span class="${classes.join(" ")}"></span>`;
    })
    .join("");
  return `<div class="spines${dense}" aria-hidden="true">${bars}</div>`;
}
