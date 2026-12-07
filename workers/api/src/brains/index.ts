// v3 brains (docs/DESIGN-BRAINS-V3.md). Mounted once in ../routes.ts, after authentication.

import { Hono } from "hono";
import type { AppDeps, AppEnv } from "../types.ts";
import { agentRoutes } from "./agents.ts";
import { changesRoutes } from "./changes.ts";
import { dataRoutes } from "./data.ts";
import { gapsRoutes } from "./gaps.ts";
import { graphApiRoutes } from "./graph-api.ts";
import { insightsRoutes } from "./insights-routes.ts";
import { pushRoutes } from "./push.ts";
import { brainRoutes } from "./routes.ts";
import { showcaseRoutes } from "./showcase.ts";

export function brainsRoutes(deps: AppDeps): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  // before brainRoutes: static paths (/brains/overview, /brains/showcase, /brains/changes, /brains/repo-changes)
  // must not be matched as a :id brain parameter
  r.route("/", insightsRoutes(deps));
  r.route("/", showcaseRoutes(deps));
  r.route("/", changesRoutes(deps));
  r.route("/", graphApiRoutes(deps));
  r.route("/", brainRoutes(deps));
  r.route("/", dataRoutes(deps));
  r.route("/", gapsRoutes(deps));
  r.route("/", agentRoutes(deps));
  r.route("/", pushRoutes(deps));
  return r;
}
