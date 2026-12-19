import assert from "node:assert/strict";
import { test } from "node:test";
import { STOPPED, STUCK_MESSAGE, voiceStartMessage, worthRetrying } from "../src/lib/failures.js";

test("a failed chapter is retried unless it was stopped or already hung", () => {
  assert.equal(worthRetrying("no available backend found. ERR: [wasm] RangeError: Out of memory"), true);
  assert.equal(worthRetrying("Aborted(OOM)"), true);
  assert.equal(worthRetrying(STOPPED), false);
  assert.equal(worthRetrying(STUCK_MESSAGE), false);
});

test("running out of memory tells the listener what to do", () => {
  const message = voiceStartMessage("no available backend found. ERR: [wasm] RangeError: Out of memory");
  assert.match(message, /ran out of memory/);
  assert.match(message, /Try again/);
  assert.doesNotMatch(message, /backend/);
});

test("other start failures keep the engine's message", () => {
  assert.equal(voiceStartMessage("Download failed (404)"), "The voice couldn't start: Download failed (404)");
  assert.equal(voiceStartMessage(STUCK_MESSAGE), "The voice got stuck while loading.");
  assert.equal(voiceStartMessage(undefined), "The voice couldn't start: unknown error");
});
