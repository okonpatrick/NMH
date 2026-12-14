import { notImplemented } from "../not-implemented.js";

export function createShopsService() {
  return Object.freeze({
    applyForShop: () => notImplemented("shops", "applyForShop"),
    listMyShops: () => notImplemented("shops", "listMyShops"),
    getMyShop: () => notImplemented("shops", "getMyShop"),
    getPublicShop: () => notImplemented("shops", "getPublicShop"),
    reviewApplication: () => notImplemented("shops", "reviewApplication"),
    decideApplication: () => notImplemented("shops", "decideApplication"),
  });
}
