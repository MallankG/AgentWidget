import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no layout, so there is nothing to observe.
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
afterEach(cleanup);
