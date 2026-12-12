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
        detectSessionInUrl: false,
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

/** Email a 6-digit sign-in code (creates the account the first time). */
export async function sendCode(email) {
  const { error } = await supabase().auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw new Error(friendly(error));
}

export async function verifyCode(email, code) {
  const { data, error } = await supabase().auth.verifyOtp({ email, token: code.trim(), type: "email" });
  if (error) throw new Error(friendly(error));
  return data.user;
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
