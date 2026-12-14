import { notImplemented } from "../not-implemented.js";

export function createOrdersService() {
  return Object.freeze({
    submitOrder: () => notImplemented("orders", "submitOrder"),
    getOrder: () => notImplemented("orders", "getOrder"),
    transitionOrder: () => notImplemented("orders", "transitionOrder"),
  });
}
