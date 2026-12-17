# 18 — Can the main service generate task titles?

Follow the [source comparison guide](update-the-code.md) first. After the snapshot update, inspect source only.

**Does the private service definition need a change to generate titles while runner jobs start?**

The [upstream API](../runners.md#task-titles-during-startup) can send a prompt excerpt directly to a model. The CLI image requires an explicit `AF_TITLE_MODEL` on the service. With the API engine, the team's author model is the default.

Compare the main service's versioned settings, identity and allowed model routes with the provider requirements. A model configured only on the runner or an AGY login does not provide service-side access. Identify any missing service configuration or private gateway dependency. Preserve intentional restrictions on which identities can send prompt data to models. If access depends on policy outside the source, report that part as undetermined.
