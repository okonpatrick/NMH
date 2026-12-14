import { notImplemented } from "../not-implemented.js";

export function createIdentityService() {
  return Object.freeze({
    getCurrentUser: () => notImplemented("identity", "getCurrentUser"),
  });
}
