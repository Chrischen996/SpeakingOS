/**
 * Resolve a JWT signing secret from config. The committed `.env.example`
 * ships `replace-with-...` placeholders: those count as unset. In
 * production that is fatal (refusing to boot beats silently signing with
 * a public value); in development we fall back to a clearly-marked local
 * secret so `npm run dev` works out of the box.
 */
export function resolveJwtSecret(value: string | undefined, name: string): string {
  if (value && !value.startsWith('replace-with-')) {
    return value;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`${name} is not set (or still a placeholder); refusing to start`);
  }
  return `dev-only-${name.toLowerCase()}`;
}
