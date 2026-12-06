export function initialCapability(configured) {
  return { capabilityState: configured ? 'configured_untested' : 'not_configured', checkedAt: null, httpStatus: null };
}

export function checkedCapability(capabilityState, httpStatus = null) {
  return { capabilityState, checkedAt: new Date().toISOString(), httpStatus };
}

export function httpFailureState(status) {
  if (status === 429) return 'rate_limited';
  if (status === 408 || status === 504) return 'timeout';
  return 'error';
}
