import { notImplemented } from "../not-implemented.js";

export function createInventoryService() {
  return Object.freeze({
    getInventory: () => notImplemented("inventory", "getInventory"),
    adjustInventory: () => notImplemented("inventory", "adjustInventory"),
  });
}
