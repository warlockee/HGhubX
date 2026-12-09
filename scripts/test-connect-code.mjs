// 连接码解析：认连接码 / 链接，不吞普通地址
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConnectCode, formatCode, sanitizeCode, looksLikeAddress } from "../src/connectCode.ts";

test("各种写法的连接码都能识别", () => {
  for (const s of ["9AGZ-469S-DH4D", "9agz469sdh4d", " 9agz 469s dh4d ", "9AGZ-469S-DH4D\n", "9AGZ469SDH4D", "hghubx://connect?c=9AGZ469SDH4D", "hghubx://connect?x=1&c=9AGZ-469S-DH4D"])
    assert.equal(parseConnectCode(s), "9AGZ469SDH4D", s);
});
test("易混字符按 Crockford 归一（O→0，I/L→1）", () => {
  assert.equal(parseConnectCode("OAGZ-469S-DH4D"), "0AGZ469SDH4D");
  assert.equal(parseConnectCode("1AGZ-469S-DH4D"), parseConnectCode("lAGZ-469S-DH4D"));
});
test("普通地址与不合格的串不会被当成连接码", () => {
  for (const s of ["https://media.infer.ing", "media.infer.ing", "192.168.68.112:17680", "http://hg.localhost", "example", "9AGZ-469S-DH4", "9AGZ-469S-DH4D-X", "", "   ", "不是码不是码不是码"])
    assert.equal(parseConnectCode(s), null, s);
});
test("格式化成 XXXX-XXXX-XXXX（14 个字符，不超过 15）", () => {
  assert.equal(formatCode("9AGZ469SDH4D"), "9AGZ-469S-DH4D");
  assert.ok(formatCode("9AGZ469SDH4D").length <= 15);
});

test("输入框边输边整理", () => {
  assert.deepEqual(sanitizeCode("9agz 469s-dh4d"), { code: "9AGZ469SDH4D", dropped: 0 });
  assert.deepEqual(sanitizeCode("9AGZ469SDH4DEXTRA"), { code: "9AGZ469SDH4D", dropped: 0 }, "超过 12 位截断");
  assert.deepEqual(sanitizeCode("oil"), { code: "011", dropped: 0 }, "O→0，I/L→1");
  assert.deepEqual(sanitizeCode("9UGZ"), { code: "9GZ", dropped: 1 }, "U 不属于连接码：丢掉并计数");
  assert.equal(sanitizeCode("hghubx://connect?c=9AGZ-469S-DH4D").code, "9AGZ469SDH4D", "连接链接");
  assert.equal(formatCode("9AGZ4"), "9AGZ-4");
});
test("粘贴网址要换到地址框，连接链接不算网址", () => {
  for (const s of ["https://example.com", "media.infer.ing", "192.168.1.2:8080", "a@b"]) assert.ok(looksLikeAddress(s), s);
  for (const s of ["9AGZ-469S-DH4D", "hghubx://connect?c=9AGZ469SDH4D", "", "abc"]) assert.ok(!looksLikeAddress(s), s);
});
