import { test } from "node:test";
import assert from "node:assert/strict";
import { isAutomatedGreetingMergeable, normalizePhone, sanitizeDownloadFilename } from "./chat-types.ts";

test("phone candidates compare international prefixes and digits only", () => {
  assert.equal(normalizePhone(" +86 (139)-0012 3456 "), "8613900123456");
  assert.equal(normalizePhone("00 86 139-0012-3456"), "8613900123456");
  assert.equal(normalizePhone("0123"), "0123");
  assert.equal(normalizePhone(" -- "), "");
});

test("only real outgoing automated greetings are mergeable", () => {
  const msg = { dir: "out", msgType: "automated_greeting_message", bodyText: " Hello " } as const;
  assert.ok(isAutomatedGreetingMergeable(msg));
  assert.ok(!isAutomatedGreetingMergeable({ ...msg, dir: "in" }));
  assert.ok(!isAutomatedGreetingMergeable({ ...msg, msgType: "chat" }));
  for (const bodyText of ["", "  ", " [自动欢迎语] "]) {
    assert.ok(!isAutomatedGreetingMergeable({ ...msg, bodyText }));
  }
});

test("filenames cannot inject headers or path separators", () => {
  assert.equal(sanitizeDownloadFilename('文/件\\\r\n"\x00.pdf'), "文件.pdf");
  for (const raw of ["", " \r\n\t ", "/\\", ".."]) assert.equal(sanitizeDownloadFilename(raw), "attachment");
});
