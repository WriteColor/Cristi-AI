export const SENSITIVE_KEY_PATTERN = /(?:api[_-]?key|client[_-]?secret|client[_-]?id|bot[_-]?token|(?:^|[_-])token$|access[_-]?token|refresh[_-]?token|auth[_-]?token|bearer[_-]?token|session[_-]?token|authorization|password|secret|private[_-]?key|credentials?)/i;

export const AUTH_SESSION_PATTERN = /(?:expires[_-]?at|authenticated|user[_-]?profile|profile[_-]?data)/i;

const SECRET_FIELD = SENSITIVE_KEY_PATTERN;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key) || AUTH_SESSION_PATTERN.test(key);
}

export function blankSensitiveValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (AUTH_SESSION_PATTERN.test(key)) {
    if (typeof value === 'boolean') return false;
    return null;
  }
  if (typeof value === 'string') return '';
  if (typeof value === 'number') return null;
  if (typeof value === 'boolean') return false;
  if (Array.isArray(value)) return [];
  if (typeof value === 'object') return null;
  return null;
}

/** Used for public config, exports and structured logs. Never returns credentials. */
export function publicSettings<T>(
  value: T,
  ancestors = new Set<object>(),
  clones = new Map<object, unknown>()
): T {
  if (value && typeof value === 'object') {
    if (ancestors.has(value)) return '[Circular]' as unknown as T;
    if (clones.has(value)) return clones.get(value) as T;
    ancestors.add(value);
  }
  try {
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      clones.set(value, arr);
      for (const item of value) {
        arr.push(publicSettings(item, ancestors, clones));
      }
      return arr as T;
    }
    if (value && typeof value === 'object') {
      const obj: Record<string, unknown> = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
      clones.set(value, obj);
      for (const [key, val] of Object.entries(value)) {
        if (!isSensitiveKey(key)) {
          Object.defineProperty(obj, key, {
            value: publicSettings(val, ancestors, clones),
            writable: true,
            enumerable: true,
            configurable: true
          });
        }
      }
      return obj as T;
    }
    return value;
  } finally {
    if (value && typeof value === 'object') {
      ancestors.delete(value);
    }
  }
}

/**
 * Sanitizes an arbitrary configuration tree for committing to Git.
 * Replaces credentials, secrets, tokens and auth states with blank/null/false values,
 * while preserving all application settings, structure and non-sensitive options intact.
 */
export function sanitizeConfigForCommit<T>(
  value: T,
  ancestors = new Set<object>(),
  clones = new Map<object, unknown>()
): T {
  if (value && typeof value === 'object') {
    if (ancestors.has(value)) return '[Circular]' as unknown as T;
    if (clones.has(value)) return clones.get(value) as T;
    ancestors.add(value);
  }
  try {
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      clones.set(value, arr);
      for (const item of value) {
        arr.push(sanitizeConfigForCommit(item, ancestors, clones));
      }
      return arr as T;
    }
    if (value && typeof value === 'object') {
      const obj: Record<string, unknown> = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
      clones.set(value, obj);
      for (const [key, val] of Object.entries(value)) {
        if (isSensitiveKey(key)) {
          Object.defineProperty(obj, key, {
            value: blankSensitiveValue(key, val),
            writable: true,
            enumerable: true,
            configurable: true
          });
        } else {
          Object.defineProperty(obj, key, {
            value: sanitizeConfigForCommit(val, ancestors, clones),
            writable: true,
            enumerable: true,
            configurable: true
          });
        }
      }
      return obj as T;
    }
    return value;
  } finally {
    if (value && typeof value === 'object') {
      ancestors.delete(value);
    }
  }
}

/**
 * Checks if a config object contains real, unblanked sensitive credentials or active sessions.
 */
export function hasSensitiveCredentials(
  value: unknown,
  ancestors = new Set<object>()
): boolean {
  if (!value || typeof value !== 'object') return false;
  if (ancestors.has(value)) return false;
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      return value.some(item => hasSensitiveCredentials(item, ancestors));
    }

    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        if (typeof val === 'string' && val.trim().length > 0) return true;
        if (typeof val === 'object' && val !== null && Object.keys(val).length > 0) return true;
      }
      if (AUTH_SESSION_PATTERN.test(key)) {
        if (key === 'authenticated' && val === true) return true;
        if (key === 'userProfile' && val !== null && typeof val === 'object' && Object.keys(val).length > 0) return true;
        if (key === 'expiresAt' && typeof val === 'number' && val > 0) return true;
      }
      if (val && typeof val === 'object') {
        if (hasSensitiveCredentials(val, ancestors)) return true;
      }
    }
    return false;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Deep merges a local override config object onto a base tracked config.
 * Local secrets and overrides take precedence over empty/blank base values,
 * while newly added base fields are preserved.
 */
export function mergeConfigObjects<T>(
  base: T,
  override: unknown,
  ancestors = new Set<object>()
): T {
  if (override === null || override === undefined) return base;
  if (typeof override !== 'object' || Array.isArray(override)) {
    return override as T;
  }
  if (!base || typeof base !== 'object' || Array.isArray(base)) {
    return override as T;
  }

  if (ancestors.has(base as object)) return base;
  ancestors.add(base as object);

  try {
    const result: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    const overrideObj = override as Record<string, unknown>;

    for (const [key, overrideVal] of Object.entries(overrideObj)) {
      if (overrideVal === undefined) continue;

      const baseVal = (base as Record<string, unknown>)[key];
      if (
        baseVal &&
        typeof baseVal === 'object' &&
        !Array.isArray(baseVal) &&
        overrideVal &&
        typeof overrideVal === 'object' &&
        !Array.isArray(overrideVal)
      ) {
        result[key] = mergeConfigObjects(baseVal, overrideVal, ancestors);
      } else {
        result[key] = overrideVal;
      }
    }

    return result as T;
  } finally {
    ancestors.delete(base as object);
  }
}

export function redactText(text: string): string {
  return text.replace(/([?&](?:key|access_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/AIza[\w-]+/g, '[REDACTED]')
    .replace(/(Bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret|authorization|password)\s*[=:]\s*(?:Bearer\s+)?)[^\s,;]+/gi, '$1[REDACTED]');
}

/**
 * Escapes characters for safe inclusion inside XML tag text content.
 */
export function escapeXml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Escapes characters for safe inclusion inside XML attribute values.
 */
export function escapeXmlAttr(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

