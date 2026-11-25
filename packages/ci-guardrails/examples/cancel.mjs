// Example cancel module for `plan-cancel --execute --cancel-module`. A real one calls your CI provider's API.
export async function cancelRun(id) {
  if (!id) throw new Error('run id required');
}
