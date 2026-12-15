/**
 * Conventional Commits, with the ticket first when there is one:
 *
 *   feat: AIC-1234 - add the thing
 *   fix(worker): stop a hung runner
 *
 * Checked by the commit-msg hook (.husky) and, for a range, by `pnpm commitlint --from <ref>`.
 */

/** A ticket key at the start of the subject, in any case; not UTF-8, SHA-256 and the like. */
const TICKET = /^\[?(?!(?:utf|sha|iso)-)[a-z]{2,10}-\d+\b/i;
const TICKET_FORM = /^[A-Z]{2,10}-\d+ - \S/;

export default {
  extends: ["@commitlint/config-conventional"],
  // The snapshots that carry upstream code into another copy (docs/hydrogen/update-the-code.md).
  ignores: [(message) => message.startsWith("Upstream snapshot: ")],
  plugins: [
    {
      rules: {
        "ticket-form": ({ subject }) => [
          !subject || !TICKET.test(subject) || TICKET_FORM.test(subject),
          "a ticket goes first, like `feat: AIC-1234 - message`",
        ],
      },
    },
  ],
  rules: {
    "ticket-form": [2, "always"],
    // Ticket keys and names such as "Node 24" start with a capital.
    "subject-case": [0],
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
  },
};
