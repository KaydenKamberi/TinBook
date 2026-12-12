// Supabase connection for cross-device sync. The URL and publishable key are
// meant to be public: what a signed-in person can read or write is limited by
// the row-level security rules in supabase/schema.sql (only their own rows).
// Never put the secret key here.
import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL = "https://vhiohhwvvlvgofezoahc.supabase.co";
export const SUPABASE_KEY = "sb_publishable_OS4lA194VQY0YIrhe9BROg_zGVjWdhs";

let client = null;

export function supabase() {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true, // clicking the email link opens the app already signed in
        flowType: "implicit", // the link works even when opened in another browser
        storageKey: "tinbook-auth",
      },
    });
  }
  return client;
}

export async function currentUser() {
  try {
    const { data } = await supabase().auth.getSession();
    return data.session?.user ?? null;
  } catch {
    return null;
  }
}

/** Email a sign-in link (and a code, if the email template includes one). */
export async function sendCode(email) {
  const { error } = await supabase().auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: location.origin },
  });
  if (error) throw new Error(friendly(error));
}

/**
 * Pull what's needed to sign in out of whatever was pasted: a 6-digit code,
 * the email's "Sign in" link (possibly wrapped by a mail app's redirect), or
 * the address the link opened (with #access_token=...).
 */
export function parseSignIn(text) {
  const raw = String(text ?? "").trim();
  if (/^\d{6,10}$/.test(raw)) return { kind: "code", code: raw };
  let decoded = raw;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      break;
    }
  }
  const access = decoded.match(/[#&?]access_token=([^&#\s]+)/);
  const refresh = decoded.match(/[#&?]refresh_token=([^&#\s]+)/);
  if (access && refresh) return { kind: "session", accessToken: access[1], refreshToken: refresh[1] };
  const token = decoded.match(/[?&]token=([^&#\s]+)/);
  if (token) {
    const type = decoded.match(/[?&]type=([a-z_]+)/)?.[1] ?? "magiclink";
    return { kind: "link", tokenHash: token[1], type };
  }
  return null;
}

export async function verifyCode(email, text) {
  const parsed = parseSignIn(text);
  if (!parsed) throw new Error("Paste the 6-digit code, or the Sign in link from the email.");
  let result;
  if (parsed.kind === "code") {
    result = await supabase().auth.verifyOtp({ email, token: parsed.code, type: "email" });
  } else if (parsed.kind === "session") {
    result = await supabase().auth.setSession({ access_token: parsed.accessToken, refresh_token: parsed.refreshToken });
  } else {
    result = await supabase().auth.verifyOtp({ token_hash: parsed.tokenHash, type: parsed.type });
  }
  if (result.error) throw new Error(friendly(result.error));
  return result.data.user;
}

export async function signOut() {
  await supabase().auth.signOut();
}

export function onAuthChange(fn) {
  return supabase().auth.onAuthStateChange((_event, session) => fn(session?.user ?? null));
}

function friendly(error) {
  const text = error?.message ?? String(error);
  if (/rate limit|too many/i.test(text)) return "Too many codes were sent. Wait a few minutes, then try again.";
  if (/expired|invalid/i.test(text)) return "That code didn't work. Check it, or send a new one.";
  if (/fetch|network/i.test(text)) return "You're offline, so sync can't reach the cloud right now.";
  return text;
}
