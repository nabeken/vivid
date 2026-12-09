// Evaluates a PAC script in a fresh V8 context with no globals besides the
// JavaScript built-ins, like Chrome's PAC environment minus its helper
// functions (which core.js does not use).

import vm from "node:vm";

export type FindProxyForURL = (url: string, host: string) => string;

export function evalPac(script: string): FindProxyForURL {
  const context = vm.createContext({});
  vm.runInContext(script, context, { timeout: 1000 });
  const fn: unknown = vm.runInContext("FindProxyForURL", context);
  if (typeof fn !== "function") throw new Error("FindProxyForURL is not defined");
  return (url, host) => {
    const r: unknown = fn(url, host);
    if (typeof r !== "string") throw new Error("FindProxyForURL did not return a string");
    return r;
  };
}
