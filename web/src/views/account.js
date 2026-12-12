// The sync button in the top bar and its sign-in sheet.
import * as cloud from "../lib/cloud.js";
import * as sync from "../lib/sync.js";
import { $, esc, openSheet, toast } from "../ui.js";

const CLOUD =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 19a5 5 0 0 1-.9-9.9A6.5 6.5 0 0 1 18.6 9.6 4.7 4.7 0 0 1 17.5 19H7zm0-2h10.5a2.7 2.7 0 0 0 .2-5.4l-1-.1-.1-1A4.5 4.5 0 0 0 8 10.3l-.2.8-.8.1A3 3 0 0 0 7 17z"/></svg>';
const CLOUD_OK =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 19a5 5 0 0 1-.9-9.9A6.5 6.5 0 0 1 18.6 9.6 4.7 4.7 0 0 1 17.5 19H7zm3.3-3.4 5.4-5.4-1.4-1.4-4 4-1.8-1.8-1.4 1.4 3.2 3.2z"/></svg>';

function ago(time) {
  if (!time) return "not yet";
  const s = Math.round((Date.now() - time) / 1000);
  if (s < 10) return "just now";
  if (s < 60) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

export function renderButton() {
  const button = $("#sync-button");
  const s = sync.getState();
  button.innerHTML = s.user ? CLOUD_OK : CLOUD;
  button.setAttribute("aria-label", s.user ? `Sync: signed in as ${s.user.email}` : "Sync your shelf across devices");
  button.classList.toggle("is-on", Boolean(s.user));
  button.classList.toggle("is-busy", s.syncing);
  button.classList.toggle("is-error", Boolean(s.error));
}

export function openAccount() {
  let email = "";
  let stage = "email"; // email -> code
  let busy = false;
  let message = "";

  openSheet(
    (sheet, close) => {
      const draw = () => {
        const s = sync.getState();
        if (s.user) {
          sheet.innerHTML = `
            <div class="sheet-grip"></div>
            <h2>Your shelf is synced</h2>
            <p class="sub">Signed in as ${esc(s.user.email)}. Your books and your place in each one stay the same on every device you sign in on. Audio is made on each device.</p>
            <p>${s.syncing ? "Syncing now." : s.error ? `<span class="warn" style="color:var(--rust)">${esc(s.error)}</span>` : `Last synced ${ago(s.lastSync)}.`}</p>
            <div class="sheet-actions">
              <button class="btn btn-primary btn-block" type="button" data-act="sync" ${s.syncing ? "disabled" : ""}>Sync now</button>
              <button class="btn btn-block" type="button" data-act="signout">Sign out on this device</button>
            </div>`;
          return;
        }
        sheet.innerHTML = `
          <div class="sheet-grip"></div>
          <h2>Sync your shelf</h2>
          <p class="sub">Sign in with your email to keep the same books, and your place in each one, on your phone and your computer. Audio is made on each device and never uploaded.</p>
          <form class="account-form">
            ${
              stage === "email"
                ? `<div class="form-row">
                    <label for="sync-email">Email</label>
                    <input id="sync-email" class="field" type="email" autocomplete="email" inputmode="email" required value="${esc(email)}" />
                    <small>We'll email you a sign-in link. No password.</small>
                  </div>
                  <button class="btn btn-primary btn-block" type="submit" ${busy ? "disabled" : ""}>${busy ? "Sending" : "Email me a sign-in link"}</button>`
                : `<div class="form-row">
                    <label for="sync-code">Sign-in link from your email</label>
                    <input id="sync-code" class="field" type="text" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" placeholder="Paste the link here" required />
                    <small>Sent to ${esc(email)}; it can take a minute. On a computer, just click <b>Sign in</b> in the email. On an iPhone, press and hold <b>Sign in</b>, tap <b>Copy Link</b>, and paste it here (opening the link would sign in Safari instead of this app).</small>
                  </div>
                  <button class="btn btn-primary btn-block" type="submit" ${busy ? "disabled" : ""}>${busy ? "Checking" : "Sign in"}</button>
                  <button class="btn btn-quiet btn-block" type="button" data-act="back">Use a different email</button>`
            }
            ${message ? `<div class="notice" style="margin-top:12px">${esc(message)}</div>` : ""}
          </form>`;
        sheet.querySelector("input")?.focus();
      };

      draw();
      const stop = sync.subscribe(() => {
        if (!sheet.hidden && sync.getState().user) draw();
      });

      sheet.addEventListener("submit", async (event) => {
        event.preventDefault();
        busy = true;
        message = "";
        try {
          if (stage === "email") {
            email = sheet.querySelector("#sync-email").value.trim();
            draw();
            await cloud.sendCode(email);
            stage = "code";
          } else {
            const code = sheet.querySelector("#sync-code").value;
            draw();
            await cloud.verifyCode(email, code);
            toast("Signed in. Syncing your shelf.");
          }
        } catch (error) {
          message = error.message;
        } finally {
          busy = false;
          draw();
        }
      });
      sheet.addEventListener("click", async (event) => {
        const act = event.target.closest("[data-act]")?.dataset.act;
        if (act === "back") {
          stage = "email";
          message = "";
          draw();
        }
        if (act === "sync") sync.syncNow();
        if (act === "signout") {
          await cloud.signOut();
          close();
          toast("Signed out. Your books stay on this device.");
        }
      });
      sheet.addEventListener("tinbook:closed", stop, { once: true });
    },
    { label: "Sync your shelf" },
  );
}
