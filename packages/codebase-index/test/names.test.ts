import { describe, expect, it } from "vitest";
import {
  endpointName,
  endpointWords,
  imageName,
  ownService,
  packageName,
  partsOf,
  projectName,
  readName,
  serviceName,
  startsOf,
  tableName,
  topicName,
  wordsOf,
  type SharedName,
} from "../src";

const keyed = (read: (text: string) => SharedName | undefined) => (text: string) => read(text)?.key;

describe("the key of a name", () => {
  it.each([
    ["maven", "com.acme:Common-Lib", "maven:com.acme:common-lib"],
    ["npm", "@acme/ui", "npm:@acme/ui"],
    // PyPI takes all of these for the same package.
    ["pypi", "Acme_Common.Lib", "pypi:acme-common-lib"],
    ["go", "github.com/acme/limits", "go:github.com/acme/limits"],
    // Go writes the major version into the name. Whoever is behind uses the same package.
    ["go", "github.com/acme/limits/v3", "go:github.com/acme/limits"],
    ["go", "gopkg.in/acme/limits.v2", "go:gopkg.in/acme/limits"],
    ["npm", "@acme/v3", "npm:@acme/v3"],
    ["maven", "com.acme:${artifactId}", undefined],
    ["npm", "a sentence", undefined],
  ] as const)("is that of the %s package %s", (ecosystem, name, key) => {
    expect(packageName(ecosystem, name)?.key).toBe(key);
  });

  it("is that of a project, whichever way its path is written", () => {
    expect(["Pay/Limits", "/pay/limits.git", " pay/limits/ "].map(keyed(projectName))).toEqual(
      Array.from({ length: 3 }, () => "pay/limits"),
    );
    expect(["limits", "pay/../limits !", ""].map(keyed(projectName))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("is that of an image in every registry that has it", () => {
    const images = [
      "registry.example.com/pay/limits:1.4",
      "mirror.example.com:5000/limits@sha256:0a1b",
      "pay/Limits",
    ];
    expect(images.map(keyed(imageName))).toEqual(["limits", "limits", "limits"]);
    // Docker's own are not the company's images of the same name.
    expect(["node:24-slim", "library/node", "acme/node"].map(keyed(imageName))).toEqual([
      "library/node",
      "library/node",
      "node",
    ]);
    expect(imageName("registry.example.com:5000/pay/limits:1.4")?.name).toBe(
      "registry.example.com:5000/pay/limits",
    );
    expect(["${IMAGE}", "a b", "x"].map(keyed(imageName))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("is that of a service in all of its environments", () => {
    const hosts = [
      "payment-limits",
      "payment-limits.pay.svc.cluster.local:8080",
      "payment_limits-dev.example.com",
      "qa-payment-limits.example.com/api",
      "payment-limits-${ENV}.example.com",
      "{{ env }}-payment-limits",
      "user:password@payment-limits-prod",
    ];
    expect(hosts.map(keyed(serviceName))).toEqual(hosts.map(() => "payment-limits"));
    // Names that every company has, and those that are not known before they are filled in.
    for (const host of ["localhost", "api.example.com", "www.example.com", "10.0.0.1", "${HOST}"])
      expect(serviceName(host)).toBeUndefined();
    expect(serviceName("pay-${NAME}-limits")).toBeUndefined();
    expect(serviceName("3f2504e0-4f89-11d3-9a0c-0305e82c3301.example.com")).toBeUndefined();
    // The repository itself can be called like an environment.
    expect(["limits-performance", "Pay_Limits", "api"].map(keyed(ownService))).toEqual([
      "limits-performance",
      "pay-limits",
      undefined,
    ]);
  });

  it("is the whole domain of a website, which is no service of that name", () => {
    for (const host of ["limits.com", "Limits.app", "limits.co.uk", "limits.com:443"])
      expect(serviceName(host)?.key).toBe(host.toLowerCase().replace(":443", ""));
    // Inside a cluster, the namespace or a word for the network comes second.
    for (const host of ["limits.payments", "limits.internal", "limits.app:8080", "limits.qa"])
      expect(serviceName(host)?.key).toBe("limits");
    expect(serviceName("limits.acme.com")?.key).toBe("limits");
  });

  it("is that of a service on Cloud Run, without what Google adds to its address", () => {
    for (const host of [
      "payment-limits-123456789012.us-east4.run.app",
      "payment-limits-dev-123456789012.europe-west1.run.app:443",
      "canary---payment-limits-123456789012.us-east4.run.app",
      "payment-limits-${PROJECT_NUMBER}.us-east4.run.app",
      // The older form, with a hash and the region.
      "payment-limits-ab12cd34ef-uk.a.run.app",
      "payment-limits-${var.hash}-uk.a.run.app",
      "canary---payment-limits-prod-ab12cd34ef-uk.a.run.app",
    ])
      expect(serviceName(host)?.key, host).toBe("payment-limits");
    // Numbers of one's own stay.
    expect(serviceName("limits-20260101.acme.io")?.key).toBe("limits-20260101");
  });

  it("is that of an endpoint, read from its end", () => {
    const paths = {
      "/limits/v1/check": "check/v1/limits",
      "/limits/{id}/history": "history/{}/limits",
      "/limits/:id/history?from=1": "history/{}/limits",
      "/limits/42/history/": "history/{}/limits",
      // Code often calls "/limits/" + id.
      "/limits/{id}": "limits",
      "/limits/": "limits",
      "/Limits/Check": "check/limits",
    };
    for (const [path, key] of Object.entries(paths)) expect(endpointName(path)?.key).toBe(key);
    for (const path of ["/limits/${accountId}/history", "${url}/limits/#{accountId}/history"])
      expect(endpointName(path)?.name).toBe("/limits/{}/history");
    // Every service has these.
    for (const path of ["/health", "/api/health", "/actuator/info", "/login", "${url}/auth/login"])
      expect(endpointName(path)).toBeUndefined();
    for (const path of ["/", "/{id}", "/1", "/a b/c", "/" + "a1/".repeat(15)])
      expect(endpointName(path)).toBeUndefined();
    expect(endpointWords("check/v1/limits/api")).toBe(2);
    expect(endpointWords("limits/{}/v1")).toBe(1);
    // One word is no address. As the whole of a path it is.
    expect(startsOf("check/v1/limits/pay")).toEqual(["check/v1/limits", "check/v1/limits/pay"]);
    expect(startsOf("limits")).toEqual(["limits"]);
  });

  it("is that of a topic, and not of a word that settings have in its place", () => {
    expect(["Limits.Checked", "limits-checked"].map(keyed(topicName))).toEqual([
      "limits.checked",
      "limits-checked",
    ]);
    for (const text of ["true", "topic", "a1", "https://sqs.example.com/1", "sqs_queue_name"])
      expect(topicName(text)).toBeUndefined();
  });

  it("is that of a table, with or without its schema", () => {
    expect(["PAY.LIMITS", '"pay"."limits"', "[dbo].[Limits]"].map(keyed(tableName))).toEqual([
      "limits",
      "limits",
      "limits",
    ]);
    expect(tableName("PAY.LIMITS")?.name).toBe("PAY.LIMITS");
    for (const text of ["dual", "select", "information_schema.tables", "ab", "a b", "limits()"])
      expect(tableName(text)).toBeUndefined();
  });

  it("is never too long, and never has characters that cannot be seen", () => {
    expect(topicName("limits." + "x".repeat(300))).toBeUndefined();
    expect(packageName("npm", "limits\u200b")).toBeUndefined();
  });
});

describe("a name that somebody asks for", () => {
  const kinds = (text: string) => readName(text).map(({ kind, key }) => kind + " " + key);

  it("is a path when it starts like one", () => {
    expect(kinds("/limits/check")).toEqual(["endpoint check/limits"]);
    expect(kinds("POST /limits/check")).toEqual(["endpoint check/limits"]);
    expect(kinds("https://payment-limits.example.com/limits/check")).toEqual([
      "endpoint check/limits",
      "service payment-limits",
    ]);
  });

  it("is otherwise all that it can be", () => {
    expect(kinds("com.acme:common")).toContain("package maven:com.acme:common");
    expect(kinds("payment-limits")).toEqual(
      expect.arrayContaining([
        "package npm:payment-limits",
        "image library/payment-limits",
        "image payment-limits",
        "service payment-limits",
        "topic payment-limits",
      ]),
    );
    expect(kinds("payment_limits")).toContain("table payment_limits");
    expect(kinds("pay/limits")).toContain("project pay/limits");
    // Everybody names the host that a module is on, and nobody means it here.
    expect(kinds("git.example.com/pay/limits/v3")).toEqual(
      expect.arrayContaining(["package go:git.example.com/pay/limits"]),
    );
    expect(kinds("git.example.com/pay/limits/v3").join("\n")).not.toContain("service");
    expect(kinds("")).toEqual([]);
  });
});

describe("the words of a text", () => {
  it("are the parts of each name and the name as a whole", () => {
    expect(partsOf("PaymentLimits_forIBANCheck2")).toEqual([
      "payment",
      "limits",
      "for",
      "iban",
      "check2",
    ]);
    expect([...wordsOf("new PaymentLimits(payment-limits, limit)")]).toEqual([
      "new",
      "payment",
      "limits",
      "paymentlimits",
      "limit",
    ]);
    expect([...wordsOf("Zahlungsgrenze für Überweisung")]).toEqual([
      "zahlungsgrenze",
      "für",
      "überweisung",
    ]);
  });

  it("are no hashes, no keywords and no more than asked for", () => {
    expect([...wordsOf("a3f5c1d9e8b7a6f5c4d3e2b1a0 limits")]).toEqual(["limits"]);
    expect([...wordsOf("return Limits", undefined, { except: new Set(["return"]) })]).toEqual([
      "limits",
    ]);
    expect(wordsOf("one two three four", undefined, { most: 2 }).size).toBe(2);
  });
});
