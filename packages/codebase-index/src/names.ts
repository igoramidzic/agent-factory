/** How names are written in the index, so that every spelling of one meets the others. */

import type { SharedKind } from "@af/core";

/** A name in the code. Repositories that have the same one can be found by its key. */
export interface SharedName {
  kind: SharedKind;
  /** The name in the one form that all of its spellings have in common. */
  key: string;
  /** As it is written where it was found. */
  name: string;
}

const LONGEST = 200;

const named = (kind: SharedKind, key: string, name: string): SharedName | undefined =>
  key && key.length <= LONGEST && !/[\p{Cc}\p{Cf}]/u.test(key + name)
    ? { kind, key, name: name.slice(0, LONGEST) }
    : undefined;

export const ECOSYSTEMS = [
  "maven",
  "npm",
  "nuget",
  "pypi",
  "go",
  "cargo",
  "gem",
  "composer",
  "helm",
  // The language itself, such as "java" with its version.
  "runtime",
] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

/** The names that mean the same package in one form. */
const SAME_PACKAGE: Partial<Record<Ecosystem, (name: string) => string>> = {
  pypi: (name) => name.replace(/[-_.]+/g, "-"),
  // The major version is a part of the name: "example.com/limits/v3", or "gopkg.in/limits.v3".
  go: (name) => name.replace(/\/v\d+$|(?<=^gopkg\.in\/.+)\.v\d+$/, ""),
};

/** A library. Maven's name is `group:artifact`. */
export function packageName(ecosystem: Ecosystem, name: string) {
  const plain = name.trim();
  if (!/^@?[\w.~-]+(?:[/:][\w.~-]+)*$/.test(plain)) return;
  const key = SAME_PACKAGE[ecosystem]?.(plain) ?? plain;
  return named("package", ecosystem + ":" + key.toLowerCase(), plain);
}

/** Another project of the same host, by its path. */
export function projectName(path: string) {
  const plain = path.trim().replace(/^\/+|(?:\.git)?\/*$/g, "");
  return /^[\w.-]+(?:\/[\w.-]+)+$/.test(plain)
    ? named("project", plain.toLowerCase(), plain)
    : undefined;
}

/**
 * A container image by its last part, since the same one is mirrored below several registries
 * and folders. Those that Docker itself publishes have no such folder and stay apart.
 */
export function imageName(reference: string) {
  const [path = ""] = reference.trim().split("@");
  const parts = path.split("/");
  const plain = path.replace(/:[^/]*$/, "");
  const last = parts.at(-1)!.replace(/:.*$/, "");
  if (!/^[\w-]+(?:[.:]\w+)*(?:\/[\w.-]+)*$/.test(plain) || !/^[\w-][\w.-]+$/.test(last)) return;
  const official = parts.length === 1 || parts[0] === "library";
  return named("image", (official ? "library/" : "") + last.toLowerCase(), plain);
}

/** What tells the environments of one service apart, as a word at the end or start of its host. */
const ENVIRONMENTS =
  "dev|devel|development|test|tst|testing|qa|qa\\d|uat|sit|st|at|aat|int|integration|stg|stage|staging|pre|preprod|preproduction|prod|prd|production|perf|performance|perftest|demo|sandbox|sbox|sbx|nonprod|np|dr|ithc|local|internal|preview|training|train|t\\d|q\\d|e\\d|env\\d?";
const environment = new RegExp(`^(?:${ENVIRONMENTS})-(?=.)|-(?:${ENVIRONMENTS})$`);
/** First words of a host that name nothing in particular. */
const GENERIC = new RegExp(
  `^(?:${ENVIRONMENTS})$|${
    /^(?:www\d?|api|apis|app|apps|web|cdn|docs?|static|assets?|help|support|blog|status|login|signin|auth|sso|mail|smtp|localhost|local|host|hostname|server|service|services|backend|frontend|gateway|proxy|db|database|redis|postgres|postgresql|mysql|mongo|mongodb|kafka|zookeeper|rabbitmq|elasticsearch|example|test|mock|wiremock|admin|portal|console|registry|git|svn|ftp|raw|storage|vault|monitoring|grafana|prometheus|schemas?|ns|s3|dynamodb|sqs|sns|metadata|instance-data|home|digital|public|private|main|default|common|shared|packages|charts|localstack)$/
      .source
  }`,
);

/** What a repository is called. Unlike a host, "limits-performance" is another one than "limits". */
export const ownService = (name: string) => {
  const label = name.trim().toLowerCase().replaceAll("_", "-");
  return /^[a-z][a-z0-9.-]{2,62}$/.test(label) && !GENERIC.test(label)
    ? named("service", label, name)
    : undefined;
};

/**
 * A domain itself, such as "acme.com". It is a website that anybody can link to, and no service
 * called "acme". With a port, or with another word at its end, it is a host of one's own network.
 */
const WEBSITE =
  /^([a-z0-9-]+\.(?:(?:co|com|org|net|gov|ac)\.[a-z]{2}|com|net|org|edu|gov|info|biz|xyz|io|ai|app|dev|me|co|us|eu|uk|de|ch|fr|nl|ca|so|sh|tv))(?::(?:80|443))?(?:\/|$)/;

/**
 * What Google adds to the name of a service on Cloud Run: the number of the project, or in its older
 * addresses a hash and the region. "canary---limits" is a version of "limits" with a tag. The hash
 * has no promised form, so an address that looks otherwise is taken as it is.
 */
const CLOUD_RUN = /^(?:[a-z0-9-]+?---)?(.+?)(?:-(?:\d{6,}|\0)|-(?:[a-z0-9]{10}|\0)-[a-z]{2})$/;

/**
 * A deployed service, from its host name or the name that it gives itself. A website is known by
 * its whole domain.
 */
export function serviceName(host: string) {
  // What is filled in later says nothing: "payments-${ENV}.internal" is "payments".
  const plain = host
    .trim()
    .replace(/\$?\{\{?[^{}]*\}?\}|\$\([^()]*\)|<[^<>]*>|%\w+%?|\$\w+/g, "\0")
    .replace(/^[^@/]*@/, "")
    .toLowerCase();
  const website = WEBSITE.exec(plain)?.[1];
  if (website) return named("service", website, website);
  let [label = ""] = plain.split(/[.:/]/);
  if (/^[^:/]+\.run\.app(?:[:/]|$)/.test(plain)) label = CLOUD_RUN.exec(label)?.[1] ?? label;
  label = label.replace(/^[\0_-]+|[\0_-]+$/g, "");
  if (label.includes("\0")) return;
  label = label.replaceAll("_", "-");
  for (let before = ""; before !== label;) {
    before = label;
    label = label.replace(environment, "");
  }
  return /^(?![0-9a-f]{8}-[0-9a-f]{4}-)[a-z][a-z0-9-]{2,62}$/.test(label) && !GENERIC.test(label)
    ? named("service", label, label)
    : undefined;
}

/** A name that some path carries because every service has it. */
const COMMON_PATH =
  /^\/?(?:(?:api|internal|public|v\d+|\{\}|[\w-]+)\/)?(?:health\w*|actuator|swagger[\w-]*|api-docs|metrics|status|info|ping|ready\w*|live\w*|is[-_]?alive|is[-_]?ready|version|log-?in|log-?out|sign-?in|sign-?out|error|errors|favicon\.ico|robots\.txt|\.well-known)(?:\/|$)|(?:^|\/)(?:oauth2?|o|oidc|sso|auth|login|sign-?in)(?:\/[\w-]+)?\/(?:callback|token|authorize|redirect|logout|endsession)\/?$/i;

/**
 * An HTTP path. Its key starts from the end: callers often put the path of a gateway or a
 * version in front, and "limits/v1" is then the start of "limits/v1/payments". Parameters are
 * "{}", and those at the end are left out, because "/limits/" + id is how code often calls.
 */
export function endpointName(path: string) {
  // The # of a placeholder does not end the path.
  const [plain = ""] = path.trim().replaceAll("#{", "${").split(/[?#]/);
  const written = plain
    .split("/")
    .filter(Boolean)
    .map((segment) => (/\0|\$\{|\{\{/.test(segment) ? "{}" : segment));
  // The address of the service, which the code gives by a name.
  while (written[0] === "{}") written.shift();
  const name = "/" + written.join("/");
  const segments = written.map((segment) =>
    /[{}<>$%*()]|^:|^\d+$|^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(segment)
      ? "{}"
      : segment.toLowerCase(),
  );
  while (segments.at(-1) === "{}") segments.pop();
  while (segments[0] === "{}") segments.shift();
  if (!segments.length || segments.length > 14 || COMMON_PATH.test(name)) return;
  if (!segments.every((segment) => segment === "{}" || /^[\w.~!'=;,@+-]+$/.test(segment))) return;
  if (!segments.some((segment) => /[a-z]{2}/.test(segment))) return;
  return named("endpoint", segments.reverse().join("/"), name);
}

/** How many segments of an endpoint's key are words. Fewer than two fit by accident. */
export const endpointWords = (key: string) =>
  key.split("/").filter((segment) => segment !== "{}" && !/^v\d+$|^api$|^rest$/.test(segment))
    .length;

/**
 * The starts of an endpoint's key that still say something, itself included. A key has the end of
 * the path first, so these are the endpoint without what a gateway puts in front of it.
 */
export function startsOf(key: string) {
  const parts = key.split("/");
  const starts = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  return starts.filter((start) => start === key || endpointWords(start) > 1);
}

/** A queue or topic. */
export function topicName(name: string) {
  const plain = name.trim();
  return /^[a-z][\w.:/-]{3,}$/i.test(plain) &&
    /[a-z]{3}/i.test(plain) &&
    // The last ones are where a name is kept, such as "sqs_queue_name", and folders of code.
    !/^(?:true|false|null|none|string|topics?|queues?|default|latest|earliest|https?:.*)$|[._-](?:name|url|arn|id)$|(?:^|\/)(?:src|libs?|dist)(?:\/|$)/i.test(
      plain,
    )
    ? named("topic", plain.toLowerCase(), plain)
    : undefined;
}

const NOT_TABLES =
  /^(?:dual|select|where|set|values|the|a|an|this|that|your|if|not|exists|only|lateral|unnest|on|as|all|each|table|sysibm|sys|information_schema|pg_\w+|sqlite_\w+|schema_version|flyway_\w+|databasechangelog\w*|schema_migrations|x|t|tmp|temp|test|foo|bar)$/;

/** A table, view or procedure. Its schema is kept in the name only, because code often omits it. */
export function tableName(name: string) {
  const plain = name.trim().replace(/["`[\]]/g, "");
  if (!/^[a-z_][\w$]*(?:\.[a-z_][\w$]*){0,3}$/i.test(plain)) return;
  const parts = plain.toLowerCase().split(".");
  const key = parts.at(-1)!;
  if (key.length < 3 || parts.some((part) => NOT_TABLES.test(part))) return;
  return named("table", key, plain);
}

/**
 * What a name can be, most specific form first. People and models write a name as they have
 * seen it, so each kind that it fits is tried.
 */
export function readName(text: string): SharedName[] {
  const plain = text.trim();
  const path =
    /^(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?((?:https?:\/\/[^/\s]+)?\/\S*)$/i.exec(
      plain,
    )?.[1];
  const url = /^https?:\/\/([^/\s]+)/i.exec(plain)?.[1];
  const names = [
    path && endpointName(path.replace(/^https?:\/\/[^/]+/i, "")),
    url && serviceName(url),
    ...(path ? [] : ECOSYSTEMS.map((ecosystem) => packageName(ecosystem, plain))),
    ...(path
      ? []
      : [
          projectName(plain),
          imageName(plain),
          // Without its folder, an image of one's own looks like one of Docker's.
          plain.includes("/") ? undefined : imageName("own/" + plain),
          // With a path, it is the host that a module or an image is on.
          plain.includes("/") ? undefined : serviceName(plain),
          topicName(plain),
          tableName(plain),
        ]),
  ];
  return names.filter((name) => !!name);
}

/**
 * Keywords of the languages. In code they stand on every page and tell nothing. In a name, a
 * comment or a text they are words like others: a case, a return, a default.
 */
export const KEYWORDS: ReadonlySet<string> = new Set(
  "abstract and any args as assert async await begin bool boolean break byte case catch char class com const constructor continue def default delete do double else end enum export extends extern false final finally float fn for foreach from func function get if implements import in include instanceof int integer interface internal is let long module namespace new nil none not null object of or org out override package param params pass private protected public readonly ref require return returns self set short static string struct super switch synchronized task then this throw throws true try type typeof undefined use using val value values var virtual void while with www yield".split(
    " ",
  ),
);

const PARTS = /[^\p{L}\p{N}]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
const WORD = /[\p{L}_$][\p{L}\p{N}_$]*(?:-[\p{L}\p{N}_$]+)*/gu;

/** The words that a name is made of, in lower case: "PaymentLimits" is payment and limits. */
export const partsOf = (name: string) =>
  name
    .split(PARTS)
    .filter((part) => part.length > 1 && part.length <= 40 && /^\p{L}/u.test(part))
    .map((part) => part.toLowerCase());

/**
 * The words of a text, in lower case, each name both in its parts and as a whole:
 * "PaymentLimits" and "payment-limits" are payment, limits and paymentlimits. PostgreSQL then
 * takes each to its stem.
 */
export function wordsOf(
  text: string,
  found = new Set<string>(),
  { most = Infinity, except }: { most?: number; except?: ReadonlySet<string> } = {},
) {
  for (const [token] of text.matchAll(WORD)) {
    if (found.size >= most) break;
    if (except?.has(token.toLowerCase())) continue;
    // Hashes and encoded data look like names and say nothing.
    if (token.length > 80 || (token.length > 20 && (token.match(/\d/g)?.length ?? 0) > 5)) continue;
    for (const part of partsOf(token)) found.add(part);
    const parts = token.split(PARTS).filter(Boolean);
    const whole = parts.join("").toLowerCase();
    if (parts.length > 1 && whole.length <= 60) found.add(whole);
  }
  return found;
}
