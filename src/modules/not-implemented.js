export function notImplemented(moduleName, operation) {
  return {
    kind: "not_implemented",
    module: moduleName,
    operation,
  };
}
