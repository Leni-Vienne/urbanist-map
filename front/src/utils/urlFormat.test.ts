import { expect, test } from "bun:test";
import { formatWikipediaLink } from "./urlFormat";

test.each([
  ["fr:Tour Eiffel", "Tour Eiffel", "fr.wikipedia.org", "/wiki/Tour_Eiffel"],
  ["zh-min-nan:Tâi-pak", "Tâi-pak", "zh-min-nan.wikipedia.org", "/wiki/T%C3%A2i-pak"],
  ["Eiffel_Tower", "Eiffel Tower", "en.wikipedia.org", "/wiki/Eiffel_Tower"],
  ["en:Category:Bridges", "Category:Bridges", "en.wikipedia.org", "/wiki/Category%3ABridges"],
])("formats the Wikipedia tag %s", (value, display, host, path) => {
  expect(formatWikipediaLink(value)).toEqual({ display, href: `https://${host}${path}` });
});

test.each([
  "example.invalid/path:Article",
  "example.invalid\\path:Article",
  "https://example.invalid/wiki/Article",
  "en:",
])("shows a malformed Wikipedia tag as text (%s)", (value) => {
  expect(formatWikipediaLink(value)).toEqual({ display: value });
});
