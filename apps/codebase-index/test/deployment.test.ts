import { describe, expect, it } from "vitest";
import { analyse, findings } from "./analyse";

describe("how a repository is built and deployed", () => {
  it("is read from the images that a Dockerfile starts from", () => {
    expect(
      findings(
        "Dockerfile",
        `ARG BASE=registry.example.com/platform/java-base:21
FROM node:24-slim AS web
FROM \${BASE} AS build
FROM build
FROM scratch
FROM \${UNKNOWN}`,
      ),
    ).toEqual([
      "uses image node [24-slim]",
      "uses image registry.example.com/platform/java-base [21]",
    ]);
  });

  it("is read from pipelines, with the templates that they include and the ones that they start", () => {
    expect(
      findings(
        ".gitlab-ci.yml",
        `include:
  - project: platform/pipelines
    ref: v3
    file: /java.yml
  - component: $CI_SERVER_FQDN/platform/scan/sast@2
deploy:
  trigger:
    project: platform/deployer
test:
  image: registry.example.com/platform/ci-java:21
  needs:
    - project: pay/ledger
      job: build
`,
      ),
    ).toEqual([
      "uses project platform/pipelines [pipeline v3]",
      "uses project platform/scan [pipeline]",
      "uses project platform/deployer [starts its pipeline]",
      "uses image registry.example.com/platform/ci-java [21]",
      "uses project pay/ledger [artifacts]",
    ]);
    expect(
      findings(
        ".github/workflows/build.yml",
        `jobs:
  build:
    uses: acme/workflows/.github/workflows/java.yml@v2
  test:
    steps:
      - uses: ./local
      - uses: acme/setup@${"a".repeat(40)}
`,
      ),
    ).toEqual(["uses project acme/workflows [workflow v2]", "uses project acme/setup [workflow]"]);
  });

  it("is read from what Kubernetes runs, and from charts whose templates are not filled in", () => {
    expect(
      findings(
        "deploy/limits.yaml",
        `kind: Deployment
metadata:
  name: payment-limits
spec:
  template:
    spec:
      containers:
        - image: registry.example.com/pay/limits:1.4
          env:
            - name: LEDGER_URL
              value: http://payment-ledger:8080
---
kind: ConfigMap
metadata:
  name: limits-config
`,
      ),
    ).toEqual([
      "provides service payment-limits [Deployment]",
      "uses image registry.example.com/pay/limits [1.4]",
      "uses service payment-ledger [payment-ledger:8080]",
    ]);
    expect(
      findings(
        "chart/templates/deployment.yaml",
        `{{- if .Values.enabled }}\nspec:\n  containers:\n    - image: registry.example.com/pay/sidecar:2.0\n{{- end }}\n`,
      ),
    ).toEqual(["uses image registry.example.com/pay/sidecar [2.0]"]);
  });

  it("is read from the modules of Terraform and from submodules", () => {
    expect(
      findings(
        "main.tf",
        `module "service" {
  source = "git::https://gitlab.example.com/platform/terraform-service.git//modules/run?ref=v1.2"
}
module "bucket" {
  source  = "app.terraform.io/acme/bucket/google"
  version = "2.0.0"
}
module "local" {
  source = "./modules/local"
}`,
      ),
    ).toEqual([
      "uses project platform/terraform-service [v1.2]",
      "uses project acme/terraform-google-bucket [2.0.0]",
    ]);
    expect(
      findings(
        ".gitmodules",
        `[submodule "common"]\n\tpath = common\n\turl = git@gitlab.example.com:pay/common.git\n`,
      ),
    ).toEqual(["uses project pay/common [submodule]"]);
  });
});

describe("what a repository says about itself", () => {
  it("is taken from its readme, without badges, code and what could be a credential", () => {
    const { facts, words } = analyse({
      "README.md": `<!-- hidden -->
# Payment limits
[![build](https://example.com/badge.svg)](https://example.com)

Checks **payments** against the [limits](docs/limits.md) of an account.
password=hunter2hunter2

\`\`\`sh
pnpm install
\`\`\`
`,
      "docs/README.md": "Something else",
      CODEOWNERS: "* @pay/limits @someone # all\n/docs @pay/writers\n",
      "src/Limits.java": 'class Limits { String token = "password=hunter2hunter2"; }',
    });
    expect(facts).toMatchObject({
      readme: "Payment limits\nChecks payments against the limits of an account.",
      owners: ["@pay/limits", "@someone"],
      languages: ["Java"],
      files: 4,
    });
    expect(words).not.toContain("hunter2hunter2");
    expect(words).toContain("payments");
  });

  it("is taken from its catalog file, where it has one", () => {
    const { facts } = analyse({
      "catalog-info.yaml": `kind: Component
metadata:
  name: limits
  description: Checks payments against limits
spec:
  type: service
  owner: group:pay
  system: payments
  lifecycle: production
`,
    });
    expect(facts).toMatchObject({
      description: "Checks payments against limits",
      owner: "group:pay",
      system: "payments",
      lifecycle: "production",
    });
  });

  it("starts with its own name, as a project, a service and an image", () => {
    const { links } = analyse({}, "pay/payment-limits");
    expect(links.map(({ role, kind, name }) => `${role} ${kind} ${name}`)).toEqual([
      "provides project pay/payment-limits",
      "provides service payment-limits",
      "provides image pay/payment-limits",
    ]);
  });
});
