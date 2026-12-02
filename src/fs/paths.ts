import path from "node:path";

export interface Paths {
  root: string;
  data: string;
  state: string;
  cache: string;
  raw: string;
  out: string;
  logs: string;
  fixtures: string;
  stateFile: (name: string) => string;
  rawFile: (provider: string, name: string) => string;
  outFile: (sub: string, name: string) => string;
  fixtureFile: (...parts: string[]) => string;
}

export function createPaths(root: string): Paths {
  const data = path.join(root, "data");
  const state = path.join(data, "state");
  const cache = path.join(data, "cache");
  const raw = path.join(data, "raw");
  const out = path.join(root, "out");
  const logs = path.join(root, "logs");
  const fixtures = path.join(root, "fixtures");
  return {
    root,
    data,
    state,
    cache,
    raw,
    out,
    logs,
    fixtures,
    stateFile: (name) => path.join(state, name),
    rawFile: (provider, name) => path.join(raw, provider, name),
    outFile: (sub, name) => path.join(out, sub, name),
    fixtureFile: (...parts) => path.join(fixtures, ...parts),
  };
}

/** Default project root: HARVEST_ROOT env or current working directory. */
export function defaultRoot(): string {
  return process.env.HARVEST_ROOT ?? process.cwd();
}
