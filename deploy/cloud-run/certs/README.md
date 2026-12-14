Root certificates for the single-container image (`Dockerfile` at the repository root).

If the deployed service reaches the internet, the code host or the model through a
proxy that re-signs TLS traffic, put the organisation's root certificate(s) here as
PEM files ending in `.crt`, in the deployment's own copy of this repository. They
are added to the image's trust store.

No certificate belongs in the public repository: this folder holds only this file there.
