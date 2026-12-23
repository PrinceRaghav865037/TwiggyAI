import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// next/navigation needs the App Router; replace it with a recording stub for every test file.
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
(globalThis as any).__nav = nav;
vi.mock("next/navigation", () => ({
  useRouter: () => nav, usePathname: () => "/explore", useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => { nav.push.mockClear(); nav.replace.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.localStorage.clear(); });
