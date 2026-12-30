import { registerHooks } from 'node:module';

// Source files use bundler-style extensionless relative imports. Node's ESM
// resolver needs an extension, so append `.ts` for relative specifiers that
// have none. Type stripping then runs as usual.
registerHooks({
  resolve(specifier, context, nextResolve) {
    const needsExtension = specifier.startsWith('.') && !/\.[a-zA-Z]+$/.test(specifier);
    if (needsExtension) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        /* fall through to the default resolution */
      }
    }
    return nextResolve(specifier, context);
  },
});
