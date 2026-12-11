Root certificates for the sandbox image.

If this machine reaches the internet through a proxy that re-signs TLS traffic,
put the organisation's root certificate(s) here as PEM files ending in `.crt`
before running `pnpm sandbox:build`. They are added to the image's trust store.

The certificates themselves are not committed (see `.gitignore`).
