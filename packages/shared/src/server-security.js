export function assertStrongSecret(name, value) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  const placeholder = /^(?:local|demo|test|default|example|change[-_ ]?me|your[-_ ]|placeholder)(?:[-_ ]|$)/i;
  if (normalized.length < 32 || placeholder.test(normalized)) {
    throw new Error(`${name} must be a non-default secret of at least 32 characters`);
  }
}

export function assertHttpsUrl(name, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an HTTPS URL`);
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
    throw new Error(`${name} must be an HTTPS URL without embedded credentials`);
  }
  return url;
}

export function assertDistinctOrigins(leftName, leftValue, rightName, rightValue) {
  const left = new URL(leftValue);
  const right = new URL(rightValue);
  if (left.origin === right.origin) {
    throw new Error(`${leftName} and ${rightName} must use separate origins`);
  }
}
