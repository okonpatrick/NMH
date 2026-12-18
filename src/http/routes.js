function queryFromUrl(url) {
  const query = Object.create(null);
  for (const [key, value] of url.searchParams) {
    if (!Object.hasOwn(query, key)) {
      query[key] = value;
    } else if (Array.isArray(query[key])) {
      query[key].push(value);
    } else {
      query[key] = [query[key], value];
    }
  }
  return query;
}

function route(
  method,
  pattern,
  service,
  operation,
  {
    requiresJsonBody = false,
    publicRoute = false,
    roles = [],
    pathParamNames = [],
    jsonContentTypes = ["application/json"],
    successStatus = 200,
  } = {},
) {
  return {
    method,
    pattern,
    operation,
    successStatus,
    requiresJsonBody,
    jsonContentTypes,
    requiresAuthentication: !publicRoute,
    requiredRoles: roles,
    template: pattern.source
      .replace(/^\^|\$$/g, "")
      .replaceAll("\\/", "/")
      .replaceAll("([^/]+)", "{id}")
      .replaceAll("[^/]+", "{id}"),
    invoke: (context, url) => {
      const match = pattern.exec(url.pathname);
      const params = Object.fromEntries(
        pathParamNames.map((name, index) => [name, match?.[index + 1]]),
      );
      return service[operation]({ ...context, params, query: queryFromUrl(url) });
    },
  };
}

export function registerRoutes(modules) {
  return [
    route("POST", /^\/v1\/identity\/register$/, modules.identity, "register", {
      requiresJsonBody: true,
      publicRoute: true,
      successStatus: 201,
    }),
    route("POST", /^\/v1\/identity\/sign-in$/, modules.identity, "signIn", {
      requiresJsonBody: true,
      publicRoute: true,
    }),
    route("GET", /^\/v1\/me$/, modules.identity, "getCurrentUser"),
    route("POST", /^\/v1\/seller\/shop-applications$/, modules.shops, "applyForShop", {
      requiresJsonBody: true,
      roles: ["customer", "seller"],
      successStatus: 201,
    }),
    route("GET", /^\/v1\/seller\/shops$/, modules.shops, "listMyShops", {
      roles: ["seller"],
    }),
    route("POST", /^\/v1\/seller\/shops$/, modules.shops, "createShop", {
      requiresJsonBody: true,
      roles: ["seller"],
      successStatus: 201,
    }),
    route(
      "GET",
      /^\/v1\/seller\/shops\/([^/]+)$/,
      modules.shops,
      "getMyShop",
      { roles: ["seller"], pathParamNames: ["shopId"] },
    ),
    route(
      "PATCH",
      /^\/v1\/seller\/shops\/([^/]+)$/,
      modules.shops,
      "updateMyShop",
      {
        requiresJsonBody: true,
        roles: ["seller"],
        pathParamNames: ["shopId"],
      },
    ),
    route("GET", /^\/v1\/shops\/[^/]+$/, modules.shops, "getPublicShop", {
      publicRoute: true,
    }),
    route(
      "GET",
      /^\/v1\/admin\/shop-applications\/([^/]+)$/,
      modules.shops,
      "reviewApplication",
      { roles: ["administrator"], pathParamNames: ["applicationId"] },
    ),
    route(
      "POST",
      /^\/v1\/admin\/shop-applications\/([^/]+)\/decision$/,
      modules.shops,
      "decideApplication",
      {
        requiresJsonBody: true,
        roles: ["administrator"],
        pathParamNames: ["applicationId"],
      },
    ),
    route("GET", /^\/v1\/listings$/, modules.catalogue, "browseListings", {
      publicRoute: true,
    }),
    route("GET", /^\/v1\/listings\/[^/]+$/, modules.catalogue, "getListing", {
      publicRoute: true,
    }),
    route(
      "GET",
      /^\/v1\/seller\/shops\/([^/]+)\/listings$/,
      modules.catalogue,
      "listSellerListings",
      { roles: ["seller"], pathParamNames: ["shopId"] },
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/([^/]+)\/listings$/,
      modules.catalogue,
      "createListing",
      { requiresJsonBody: true, roles: ["seller"], pathParamNames: ["shopId"], successStatus: 201 },
    ),
    route(
      "GET",
      /^\/v1\/seller\/shops\/([^/]+)\/listings\/([^/]+)$/,
      modules.catalogue,
      "getSellerListing",
      { roles: ["seller"], pathParamNames: ["shopId", "listingId"] },
    ),
    route(
      "PATCH",
      /^\/v1\/seller\/shops\/([^/]+)\/listings\/([^/]+)$/,
      modules.catalogue,
      "updateListing",
      {
        requiresJsonBody: true,
        jsonContentTypes: ["application/merge-patch+json"],
        roles: ["seller"],
        pathParamNames: ["shopId", "listingId"],
      },
    ),
    route(
      "DELETE",
      /^\/v1\/seller\/shops\/([^/]+)\/listings\/([^/]+)$/,
      modules.catalogue,
      "archiveListing",
      {
        roles: ["seller"],
        pathParamNames: ["shopId", "listingId"],
        successStatus: 204,
      },
    ),
    route(
      "POST",
      /^\/v1\/seller\/shops\/([^/]+)\/listings\/([^/]+)\/publication$/,
      modules.catalogue,
      "setPublication",
      {
        requiresJsonBody: true,
        roles: ["seller"],
        pathParamNames: ["shopId", "listingId"],
      },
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
