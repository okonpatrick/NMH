import { notImplemented } from "../not-implemented.js";

export function createCatalogueService() {
  return Object.freeze({
    browseListings: () => notImplemented("catalogue", "browseListings"),
    getListing: () => notImplemented("catalogue", "getListing"),
    listSellerListings: () => notImplemented("catalogue", "listSellerListings"),
    createListing: () => notImplemented("catalogue", "createListing"),
    updateListing: () => notImplemented("catalogue", "updateListing"),
    setPublication: () => notImplemented("catalogue", "setPublication"),
  });
}
