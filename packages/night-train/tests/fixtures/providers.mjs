// Providers module for CLI tests: hands back whatever the test stored on globalThis.
export async function createProviders() {
  return globalThis.__nightTrainProviders;
}
