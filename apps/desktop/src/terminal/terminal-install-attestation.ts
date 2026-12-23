// Current stages do not produce a verified installed Linux Terminal bundle. Keep this
// undefined in source. An independently approved authenticated Linux build must embed
// the exact terminal manifest digest in its own trusted Main binary, not an env var,
// command line, renderer bit, or value read from the package being checked.
export const terminalExpectedManifestSha256: string | undefined = undefined
