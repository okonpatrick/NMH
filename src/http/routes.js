function route(method, pattern, service, operation) {
  return {
    method,
    pattern,
    template: pattern.source
      .replace(/^\^|\$$/g, "")
      .replaceAll("\\/", "/")
      .replaceAll("[^/]+", "{id}"),
    invoke: () => service[operation](),
  };
}

export function registerRoutes(modules) {
  return [
    route("GET", /^\/v1\/me$/, modules.identity, "getCurrentUser"),
    route("POST", /^\/v1\/seller\/shop-applications$/, modules.shops, "applyForShop"),
    route("GET", /^\/v1\/seller\/shops$/, modules.shops, "listMyShops"),
    route("GET", /^\/v1\/seller\/shops\/[^/]+$/, modules.shops, "getMyShop"),
    route("GET", /^\/v1\/shops\/[^/]+$/, modules.shops, "getPublicShop"),
    route(
      "GET",
      /^\/v1\/admin\/shop-applications\/[^/]+$/,
      modules.shops,
      "reviewApplication",
    ),
    route(
      "POST",
      /^\/v1\/admin\/shop-applications\/[^/]+\/decision$/,
      modules.shops,
      "decideApplication",
    ),
    route("GET", /^\/v1\/listings$/, modules.catalogue, "browseListings"),
    route("GET", /^\/v1\/listings\/[^/]+$/, modules.catalogue, "getListing"),
    route(
      "GET",
      /^\/v1\/seller\/shops\/[^/]+\/listings$/,
      modules.catalogue,
      "listSellerListings",
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings$/,
      modules.catalogue,
      "createListing",
    ),
    route(
      "PATCH",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+$/,
      modules.catalogue,
      "updateListing",
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/publication$/,
      modules.catalogue,
      "setPublication",
    ),
    route(
      "GET",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/inventory$/,
      modules.inventory,
      "getInventory",
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/inventory\/adjustments$/,
      modules.inventory,
      "adjustInventory",
    ),
    route("POST", /^\/v1\/orders$/, modules.orders, "submitOrder"),
    route("GET", /^\/v1\/orders\/[^/]+$/, modules.orders, "getOrder"),
    route(
      "POST",
      /^\/v1\/seller\/orders\/[^/]+\/transitions$/,
      modules.orders,
      "transitionOrder",
    ),
    route(
      "GET",
      /^\/v1\/orders\/[^/]+\/notifications$/,
      modules.notifications,
      "getOrderNotificationStatus",
    ),
  ];
}
