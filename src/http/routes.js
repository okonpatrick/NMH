function route(
  method,
  pattern,
  service,
  operation,
  { requiresJsonBody = false, publicRoute = false, roles = [] } = {},
) {
  return {
    method,
    pattern,
    operation,
    requiresJsonBody,
    requiresAuthentication: !publicRoute,
    requiredRoles: roles,
    template: pattern.source
      .replace(/^\^|\$$/g, "")
      .replaceAll("\\/", "/")
      .replaceAll("[^/]+", "{id}"),
    invoke: (context) => service[operation](context),
  };
}

export function registerRoutes(modules) {
  return [
    route("POST", /^\/v1\/identity\/register$/, modules.identity, "register", {
      requiresJsonBody: true,
      publicRoute: true,
    }),
    route("POST", /^\/v1\/identity\/sign-in$/, modules.identity, "signIn", {
      requiresJsonBody: true,
      publicRoute: true,
    }),
    route("GET", /^\/v1\/me$/, modules.identity, "getCurrentUser"),
    route("POST", /^\/v1\/seller\/shop-applications$/, modules.shops, "applyForShop", {
      roles: ["customer", "seller"],
    }),
    route("GET", /^\/v1\/seller\/shops$/, modules.shops, "listMyShops", {
      roles: ["seller"],
    }),
    route("GET", /^\/v1\/seller\/shops\/[^/]+$/, modules.shops, "getMyShop", {
      roles: ["seller"],
    }),
    route("GET", /^\/v1\/shops\/[^/]+$/, modules.shops, "getPublicShop", {
      publicRoute: true,
    }),
    route(
      "GET",
      /^\/v1\/admin\/shop-applications\/[^/]+$/,
      modules.shops,
      "reviewApplication",
      { roles: ["administrator"] },
    ),
    route(
      "POST",
      /^\/v1\/admin\/shop-applications\/[^/]+\/decision$/,
      modules.shops,
      "decideApplication",
      { roles: ["administrator"] },
    ),
    route("GET", /^\/v1\/listings$/, modules.catalogue, "browseListings", {
      publicRoute: true,
    }),
    route("GET", /^\/v1\/listings\/[^/]+$/, modules.catalogue, "getListing", {
      publicRoute: true,
    }),
    route(
      "GET",
      /^\/v1\/seller\/shops\/[^/]+\/listings$/,
      modules.catalogue,
      "listSellerListings",
      { roles: ["seller"] },
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings$/,
      modules.catalogue,
      "createListing",
      { roles: ["seller"] },
    ),
    route(
      "PATCH",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+$/,
      modules.catalogue,
      "updateListing",
      { roles: ["seller"] },
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/publication$/,
      modules.catalogue,
      "setPublication",
      { roles: ["seller"] },
    ),
    route(
      "GET",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/inventory$/,
      modules.inventory,
      "getInventory",
      { roles: ["seller"] },
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/[^/]+\/listings\/[^/]+\/inventory\/adjustments$/,
      modules.inventory,
      "adjustInventory",
      { roles: ["seller"] },
    ),
    route("POST", /^\/v1\/orders$/, modules.orders, "submitOrder", {
      roles: ["customer"],
    }),
    route("GET", /^\/v1\/orders\/[^/]+$/, modules.orders, "getOrder", {
      roles: ["customer", "seller"],
    }),
    route(
      "POST",
      /^\/v1\/seller\/orders\/[^/]+\/transitions$/,
      modules.orders,
      "transitionOrder",
      { roles: ["seller"] },
    ),
    route(
      "GET",
      /^\/v1\/orders\/[^/]+\/notifications$/,
      modules.notifications,
      "getOrderNotificationStatus",
      { roles: ["customer", "seller"] },
    ),
  ];
}
