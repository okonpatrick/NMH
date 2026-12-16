export function hasAnyRole(actor, allowedRoles) {
  if (!Array.isArray(allowedRoles)) {
    return false;
  }
  if (allowedRoles.length === 0) {
    return true;
  }
  return allowedRoles.some((role) => actor.roles.includes(role));
}
