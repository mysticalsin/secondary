import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";
import { installTestApi } from "./http-stub";

beforeEach(() => {
  installTestApi("ceo");
});

afterEach(() => cleanup());
