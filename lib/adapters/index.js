import { gitAdapter } from "./git.js";

/** Real, read-only adapters shipped with the studio. Mock is test-only and excluded. */
export function defaultAdapters() {
  return [gitAdapter];
}
