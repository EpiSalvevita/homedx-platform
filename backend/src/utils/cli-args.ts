/**
 * Reads "--name value" pairs for operator scripts. A flag without a value, or
 * followed directly by another flag, is an error (no silent empty values).
 */
export function readCliArgs(argv: string[], names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const index = argv.indexOf(`--${name}`);
    if (index < 0) throw new Error(`Missing --${name}`);
    const value = argv[index + 1]?.trim();
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${name}`);
    out[name] = value;
  }
  return out;
}
