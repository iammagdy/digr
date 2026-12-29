import { expect, it } from "vitest";
import { classOfField, usefulFieldsOfPage } from "../src/lib/agentMission/fields";

const ITEM_LINK = "https://example.com/p/1";
const MAP_LINK = "https://maps.example/@30.1,31.1";

it("reads a URL in a contact key as the item link and keeps actual contacts and websites distinct", () => {
  for (const key of ["email", "email_address", "phone"]) {
    expect.soft(classOfField(key, ITEM_LINK), key).toBe("link");
  }
  expect.soft(classOfField("email", MAP_LINK)).toBe("link");
  expect(classOfField("email", "contact@example.com")).toBe("email");
  expect(classOfField("phone_number", "+20 2 2345 6789")).toBe("phone");
  expect(classOfField("website", "https://company.example")).toBeNull();
  expect(classOfField("avatar", "https://cdn.example/a.png")).toBeNull();
  expect(classOfField("link", ITEM_LINK)).toBe("link");
});

it("keeps a source page's item link even when its only key is email", () => {
  const page = JSON.stringify({ items: [{ email: ITEM_LINK }] });
  expect(usefulFieldsOfPage(page)).toEqual([{ cls: "link", path: "email" }]);
});
