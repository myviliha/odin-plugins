import assert from "node:assert/strict";
import { test } from "node:test";
import { screenOf, screensInCode } from "./routes.mjs";

test("ODIN-185: screens are found in each framework's page files", () => {
  const cases = {
    "app/(shop)/cart/page.tsx": "/cart",
    "pages/users/[id].tsx": "/users/:id",
    "app/routes/users.$id.tsx": "/users/:id",
    "app/routes/_index.tsx": "/",
    "app/routes/page.tsx": "/routes",
    "src/routes/blog/[slug]/+page.svelte": "/blog/:slug",
    "pages/users/[id].vue": "/users/:id",
    "src/pages/about.astro": "/about",
    "pages/_app.tsx": null,
    "src/lib/util.ts": null,
  };
  for (const [path, want] of Object.entries(cases)) assert.equal(screenOf(path), want, path);
});

test("ODIN-185: routers defined in code name their screens", () => {
  const text = `<Route path="/settings" element={<Settings />} />\nconst routes = [{ path: "users/:id", component: User }, { path: "/api", handler: x }]`;
  assert.deepEqual(screensInCode("src/router.tsx", text), ["/settings", "/users/:id"]);
  assert.deepEqual(screensInCode("README.md", text), []);
});
