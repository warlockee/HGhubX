// 连接码解析：认连接码 / 链接，不吞普通地址
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConnectCode, formatCode } from "../src/connectCode.ts";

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
