import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseQuestionFile } from "../lib/questions.mjs";

test("데모 질문 세트가 형식에 맞고 구성 기준을 채운다", () => {
  const f = parseQuestionFile(readFileSync(new URL("../examples/release-lab.questions.json", import.meta.url), "utf8"));
  assert.equal(f.space, "release-lab");
  assert.ok(f.questions.length >= 33);
  assert.ok(f.questions.filter((q) => q.expect === "absent").length >= 5);
  assert.ok(f.questions.filter((q) => q.holdout).length >= 5);
});
