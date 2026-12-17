# 25 — Agent connections through the gateway

Follow the [source comparison guide](update-the-code.md) once upstream `main` includes `0017_agent_intake` and the matching API, MCP and web changes. After the update, inspect source only.

Do the private gateway and authentication rules allow a non-browser client to reach the [hosted MCP endpoint](../../apps/mcp-server/README.md#credentials-and-deployment) with its own factory credential?

Compare versioned path and method filters for `POST /v1/mcp`, `GET` and `POST /v1/me/mcp-tokens` and `DELETE /v1/me/mcp-tokens/:id`. Check whether the gateway replaces the Authorization header, restricts its prefix to `af_`, inserts a browser Origin, strips MCP headers or forces an interactive login on MCP requests. The account routes use a normal factory session. Only the MCP endpoint accepts an `afm_` token. Keep intentional identity and network restrictions.

Report whether the company source requires a change and the smallest compatible adjustment. If routing depends on configuration outside the source, identify that dependency as undetermined.
