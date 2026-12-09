import { expect, test } from "bun:test";
import { detectOsmEditorLocale } from "./osmEditorLocale";

test("keeps the browser's region when the regional catalog uses the requested script", () => {
  expect(detectOsmEditorLocale(["zh-Hant-HK"], "fr")).toBe("zh-HK");
  expect(detectOsmEditorLocale(["pt-Latn-BR"], "fr")).toBe("pt-BR");
});

test("prefers the requested Chinese script over a conflicting regional catalog", () => {
  expect(detectOsmEditorLocale(["zh-Hans-HK"], "fr")).toBe("zh-CN");
});
