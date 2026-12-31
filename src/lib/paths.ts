const base = import.meta.env.BASE_URL;

/** Resolve an app path against Astro's configured `base` (trailing slash included). */
export function withBase(path = '/'): string {
  const root = base.endsWith('/') ? base : `${base}/`;
  return `${root}${path.replace(/^\/+/, '')}`;
}
