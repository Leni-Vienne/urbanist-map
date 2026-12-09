import { expect, test } from "bun:test";
import { imageRequiresCredentials } from "./imageUrl";

test("only this app's uploads require credentials", () => {
  expect(imageRequiresCredentials("/uploads/image.webp")).toBeTrue();
  expect(imageRequiresCredentials("/uploads/thumbnails/image.webp")).toBeTrue();
});

test("public and third-party images never require credentials", () => {
  expect(imageRequiresCredentials("data:image/png;base64,aW1hZ2U=")).toBeFalse();
  expect(imageRequiresCredentials("blob:http://localhost/123")).toBeFalse();
  expect(
    imageRequiresCredentials("https://commons.wikimedia.org/wiki/Special:FilePath/a.jpg"),
  ).toBeFalse();
  expect(imageRequiresCredentials("https://cdn.example.com/uploads/image.webp")).toBeFalse();
});
