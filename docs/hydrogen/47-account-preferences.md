# 47 · Account preferences

Follow the [snapshot and comparison guide](update-the-code.md) first. The snapshot must include [migration 0034](../../packages/db/migrations/0034_remove_onboarding.sql).

Does any company-only account integration still require tour completion? Check private sign-in overrides, API consumers and user queries for reads or writes of `users.onboarding_completed`, a required `user.onboardingCompleted` in `GET /v1/me`, or calls to `PUT /v1/me/onboarding`. Upstream removed all three. A required field, query against the dropped column or caller that depends on success needs a company change. Leave unrelated identity and access controls alone.

Report the source finding using the [review format](README.md#report).
