import type { AgentKind, ScriptedTurn } from "@af/core/testing";

export const prompt =
  "Set the store’s free shipping rule. Decide what happens when an order totals exactly $50 and when a coupon brings the total below $50.";
export const file = "shipping.js";

const issues = [
  {
    id: "R1-F1",
    title: "Should a $50 order ship free?",
    accept: "No, free shipping starts at $50.01.",
    change: "Yes, free shipping starts at $50.00.",
    detail: "The sale ad says “over $50,” but checkout says “$50 or more.”",
    dispute: "Free shipping starts at $50.01.",
    fix: "Free shipping starts at $50.00.",
  },
  {
    id: "R1-F2",
    title: "Should the order still ship free after a coupon?",
    accept: "Yes, use the $55 subtotal before the coupon.",
    change: "No, use the $45 total after the coupon.",
    detail: "A $10 coupon brings a $55 order down to $45, below the free shipping minimum.",
    dispute: "The original $55 total qualifies for free shipping.",
    fix: "Use the total after coupons to decide whether shipping is free.",
  },
];

export function decisionScript(
  agent: AgentKind,
  run: number,
  fixed: string[] = issues.map((i) => i.id),
): ScriptedTurn[] {
  const final = run >= 3;
  const active = final ? issues.filter((i) => fixed.includes(i.id)) : issues;
  const includeMinimum = final && fixed.includes("R1-F1");
  const afterCoupon = final && fixed.includes("R1-F2");
  const summary = [
    `- **$50 order** — ${includeMinimum ? "Free shipping" : "Shipping fee applies"}`,
    `- **$55 order reduced to $45** — ${afterCoupon ? "Shipping fee applies" : "Free shipping"}`,
  ].join("\n");
  if (agent === "author") {
    const amount = afterCoupon ? "cents - discount" : "cents";
    const operator = includeMinimum ? ">=" : ">";
    const write = {
      tool: "write_file",
      input: {
        path: file,
        content: `exports.freeShipping = (cents, discount = 0) => ${amount} ${operator} 5000;\n`,
      },
    };
    const submit = {
      tool: "submit_work",
      input: {
        type: "feat",
        title: "set the $50 free shipping rule",
        summary,
        testing: "Checked orders below and above $50.",
        responses:
          run === 1
            ? []
            : active.map((i) => ({
                finding_id: i.id,
                action: final ? "fixed" : "disputed",
                note: final ? i.fix : i.dispute,
              })),
      },
    };
    return run === 2 ? [[submit]] : [[write], [submit]];
  }
  return [
    [
      {
        tool: "submit_review",
        input: {
          verdict: final ? "approve" : "request_changes",
          summary: final
            ? "The shipping rule matches your decisions."
            : "Two orders need a decision. One costs exactly $50. The other drops below $50 after a coupon.",
          findings:
            run === 1
              ? issues.map((i) => ({
                  decision: { question: i.title, accept: i.accept, fix: i.change },
                  severity: "major",
                  title: i.title,
                  detail: i.detail,
                  file,
                  line: 1,
                  suggestion: i.fix,
                }))
              : [],
          prior_findings:
            run === 1
              ? []
              : active.map((i) => ({
                  decision: final ? null : { question: i.title, accept: i.accept, fix: i.change },
                  id: i.id,
                  status: final ? "resolved" : "still_open",
                  note: final ? i.fix : i.detail,
                })),
        },
      },
    ],
  ];
}
