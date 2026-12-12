import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSignIn } from "../src/lib/cloud.js";

test("a 6-digit code", () => {
  assert.deepEqual(parseSignIn(" 123456 "), { kind: "code", code: "123456" });
});

test("the email's Sign in link", () => {
  const link = "https://vhiohhwvvlvgofezoahc.supabase.co/auth/v1/verify?token=abc123def&type=magiclink&redirect_to=https://tin-book-two.vercel.app";
  assert.deepEqual(parseSignIn(link), { kind: "link", tokenHash: "abc123def", type: "magiclink" });
});

test("a signup confirmation link", () => {
  const link = "https://x.supabase.co/auth/v1/verify?token=zz9&type=signup&redirect_to=https%3A%2F%2Fa.app";
  assert.deepEqual(parseSignIn(link), { kind: "link", tokenHash: "zz9", type: "signup" });
});

test("a link wrapped by a mail app's redirect", () => {
  const inner = "https://x.supabase.co/auth/v1/verify?token=hash42&type=magiclink&redirect_to=https://a.app";
  const wrapped = `https://www.google.com/url?q=${encodeURIComponent(inner)}&sa=D`;
  assert.deepEqual(parseSignIn(wrapped), { kind: "link", tokenHash: "hash42", type: "magiclink" });
});

test("the address the link opened", () => {
  const opened = "https://tin-book-two.vercel.app/#access_token=AAA.BBB&expires_in=3600&refresh_token=rrr&token_type=bearer&type=magiclink";
  assert.deepEqual(parseSignIn(opened), { kind: "session", accessToken: "AAA.BBB", refreshToken: "rrr" });
});

test("anything else", () => {
  assert.equal(parseSignIn("hello"), null);
  assert.equal(parseSignIn(""), null);
});
