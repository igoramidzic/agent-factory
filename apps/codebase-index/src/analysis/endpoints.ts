/** The HTTP paths that a repository answers, and the addresses and paths that it calls. */

import { endpointName, endpointWords, serviceName } from "@af/codebase-index";
import { type Finds, type SourceFile } from "./finds";
import { argumentsAt, readArguments, reference, textOf, textsOf } from "./source";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
const method = (word: string) =>
  METHODS.find((name) =>
    word
      .toLowerCase()
      .replace(/^(?:map|http)/, "")
      .startsWith(name),
  )?.toUpperCase();

/** A path below another, with one slash between them. */
export const under = (base: string, path: string) =>
  "/" +
  [base, path]
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");

function provide(finds: Finds, file: SourceFile, index: number, path: string, verb = "") {
  finds.settled(file, path, (text) =>
    finds.provides(endpointName(text), file, file.source.lineAt(index), verb),
  );
}

// ---------------------------------------------------------------------------- annotations

/** Annotations of JVM frameworks and decorators of NestJS that carry a path. */
const ANNOTATION =
  /@(RequestMapping|(?:Get|Post|Put|Patch|Delete)Mapping|(?:Http|Get|Post|Put|Patch|Delete)Exchange|FeignClient|RestController|Path|Controller|Get|Post|Put|Patch|Delete|All|GET|POST|PUT|PATCH|DELETE)\b/g;
/** Attributes of ASP.NET. */
const ATTRIBUTE = /[[,]\s*(Route|RoutePrefix|ApiController|Http(?:Get|Post|Put|Patch|Delete))\b/g;
/** On a type, these say that its paths are those of another service. */
const CLIENT = /^(?:FeignClient|\w+Exchange)$/;
const MODIFIER =
  /^(?:public|private|protected|internal|final|abstract|open|sealed|data|static|partial|export|default|suspend|async|override|non-sealed|inline)$/;

/** The type that an annotation stands on, as the place of its name. Undefined on a method. */
function typeAfter(file: SourceFile, at: number): { at: number; name: string } | undefined {
  const { code } = file.source;
  const word = /\s*(@?[A-Za-z_][\w.-]*|\[|\])/y;
  for (let steps = 0; steps < 40; steps++) {
    word.lastIndex = at;
    const match = word.exec(code);
    if (!match) return;
    at = word.lastIndex;
    const [, token = ""] = match;
    if (/^(?:class|interface|object|record|struct)$/.test(token)) {
      const name = /\s+([A-Za-z_]\w*)/y;
      name.lastIndex = at;
      const found = name.exec(code)?.[1];
      return found ? { at, name: found } : undefined;
    }
    if (token === "[") {
      const list = argumentsAt(code, at - 1);
      if (!list) return;
      at = list.end;
    } else if (token.startsWith("@")) {
      const open = /\s*\(/y;
      open.lastIndex = at;
      if (open.test(code)) at = argumentsAt(code, open.lastIndex - 1)?.end ?? at;
    } else if (token !== "]" && !MODIFIER.test(token)) return;
  }
  return;
}

function readAnnotations(file: SourceFile, finds: Finds, consumed: Set<number>) {
  const { source, language } = file;
  const { code } = source;
  const dotnet = language.name === "C#";
  let scope = { type: -1, name: "", paths: [""], client: false };
  for (const match of code.matchAll(dotnet ? ATTRIBUTE : ANNOTATION)) {
    const name = match[1]!;
    const after = match.index + match[0].length;
    const open = /\s*\(/y;
    open.lastIndex = after;
    const list = open.test(code) ? argumentsAt(code, open.lastIndex - 1) : undefined;
    const { named, plain } = readArguments(list?.list ?? []);
    const given = named.get("value") ?? named.get("path") ?? named.get("Template") ?? plain[0];
    // A client's only plain argument is its name.
    const paths = name === "FeignClient" ? textsOf(named.get("path") ?? "") : textsOf(given ?? "");
    if (list)
      for (const literal of source.strings)
        if (literal.at > after && literal.at < list.end) consumed.add(literal.at);

    const type = typeAfter(file, list?.end ?? after);
    if (type) {
      if (scope.type !== type.at)
        scope = { type: type.at, name: type.name, paths: [""], client: false };
      if (paths.length) scope.paths = paths;
      if (CLIENT.test(name)) scope.client = true;
      if (name === "FeignClient") {
        const line = source.lineAt(match.index);
        const service = textOf(named.get("name") ?? named.get("value") ?? plain[0] ?? "");
        if (service)
          finds.settled(file, service, (text) =>
            finds.uses(serviceName(text), file, line, "Feign client"),
          );
        const url = textOf(named.get("url") ?? "");
        if (url) finds.settled(file, url, (text) => readUrls(file, text, line, finds));
      }
      continue;
    }
    if (/^(?:RestController|Controller|ApiController|FeignClient)$/.test(name)) continue;
    // Java's own @GET says how, and @Path beside it says where.
    if (/^(?:GET|POST|PUT|PATCH|DELETE)$/.test(name) && !paths.length) continue;
    const verb =
      method(name) ??
      method(/RequestMethod\.(\w+)/.exec(named.get("method") ?? "")?.[1] ?? "") ??
      "";
    // Retrofit's @GET("path") is on a client. JAX-RS never gives one a path.
    const client = scope.client || /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(name);
    for (const base of scope.paths)
      for (const path of paths.length ? paths : [""]) {
        const whole = (dotnet && /^~?\//.test(path) ? path.replace(/^~/, "") : under(base, path))
          .replace(/\[controller\]/gi, scope.name.replace(/Controller$/, ""))
          .replace(/\[(?:action|area)\]/gi, reference(""));
        if (whole === "/") continue;
        if (client) callPath(finds, file, match.index, whole, verb);
        else provide(finds, file, match.index, whole, verb);
      }
  }
}

// ------------------------------------------------------------------------------- routers

const STRING = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|${"`[^`]*`"}|[A-Z][A-Za-z_]*\.[\w.]+|[A-Z][A-Z0-9_]{2,})`;
/** `app.get("/limits", …)`, `[HttpGet]`-less `app.MapGet`, `r.GET`, `http.HandleFunc`. */
const ROUTE = new RegExp(
  String.raw`(@)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\.\s*(get|post|put|patch|delete|all|route|GET|POST|PUT|PATCH|DELETE|Any|Get|Post|Put|Patch|Delete|HandleFunc|Handle|Map(?:Get|Post|Put|Patch|Delete|Methods)|add_(?:get|post|put|patch|delete|api_route)|add_url_rule)\s*(?:<[^<>()\n]{0,200}>\s*)?\(\s*${STRING}\s*([,)])`,
  "g",
);
/** Who answers requests, by the names that people give them. Others call somebody. */
const SERVER =
  /^(?:app|server|router|routes?|fastify|api|mux|http|r|e|g|v\d+|group|web|application|endpoints|builder|instance)$|(?:router|routes?|group|blueprint|_bp|mux|app|server)$/i;
const GROUPS = new RegExp(
  String.raw`([A-Za-z_$][\w$]*)\s*:?=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\.\s*(?:MapGroup|Group|group|basePath)\(\s*${STRING}`,
  "g",
);
const PREFIXED = new RegExp(
  String.raw`([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?=\s*(?:\w+\.)?(?:APIRouter|Blueprint)\([^()]{0,300}?\b(?:url_)?prefix\s*=\s*${STRING}`,
  "g",
);

function readRoutes(file: SourceFile, finds: Finds, consumed: Set<number>) {
  const { code } = file.source;
  // `server.post(path, …)` of a client calls a server that it keeps under that name.
  if (/client[^/]*$/i.test(file.path)) return;
  const prefixes = new Map<string, string>();
  for (const [, name, path] of code.matchAll(PREFIXED)) prefixes.set(name!, textOf(path!) ?? "");
  for (const [, name, from, path] of code.matchAll(GROUPS))
    prefixes.set(name!, under(prefixes.get(from!) ?? "", textOf(path!) ?? ""));
  for (const match of code.matchAll(ROUTE)) {
    const [whole, decorator, receiver, verb, given, next] = match;
    const last = receiver!.slice(receiver!.lastIndexOf(".") + 1);
    const path = textOf(given!);
    if (path === undefined) continue;
    // `http.get(url, options)` of a browser and `http.HandleFunc(path, …)` of Go share a name.
    const serves =
      !!decorator ||
      /^(?:Map|Handle|add_)/.test(verb!) ||
      (next === "," && SERVER.test(last) && !(last === "http" && !/^Handle/.test(verb!)));
    if (!serves) continue;
    const at = match.index + whole.lastIndexOf(given!);
    consumed.add(at + 1);
    // Go names the method in the path: "GET /limits".
    const [, inPath, plain = path] = /^([A-Z]+) (\/.*)$/.exec(path) ?? [];
    provide(
      finds,
      file,
      at,
      under(prefixes.get(last) ?? "", plain),
      inPath ?? method(verb!.replace(/^add_/, "")),
    );
  }
}

/** Files that are routes by where they are, as in Next.js. */
function readFileRoute(file: SourceFile, finds: Finds) {
  const route = /(?:^|\/)(?:pages|app)\/(api\/.+?)(?:\/route|\/index)?\.[jt]s$/.exec(
    file.path,
  )?.[1];
  if (route) finds.provides(endpointName(route.replace(/\[+(?:\.{3})?[^\]]*\]+/g, "{}")), file, 1);
}

// ---------------------------------------------------------------------------- definitions

/** Definitions of someone else's interface, kept to make a client from. */
const FOREIGN =
  /(?:^|[/_.-])(?:clients?|external|third-?party|consumers?|consumed|upstream|downstream|remote)(?:[/_.-]|$)/i;

/** An OpenAPI or Swagger definition lists every path. */
export function readDefinition(file: SourceFile, document: unknown, finds: Finds): boolean {
  if (!document || typeof document !== "object") return false;
  const { openapi, swagger, paths, servers, basePath } = document as Record<string, unknown>;
  if (!(openapi ?? swagger) || !paths || typeof paths !== "object") return false;
  const [server] = Array.isArray(servers) ? (servers as { url?: unknown }[]) : [];
  const url = typeof server?.url === "string" ? server.url : "";
  const base = typeof basePath === "string" ? basePath : url.replace(/^[a-z]+:\/\/[^/]*/i, "");
  const role = FOREIGN.test(file.path) ? "uses" : "provides";
  for (const [path, item] of Object.entries(paths)) {
    const verbs = METHODS.filter((name) => item && typeof item === "object" && name in item);
    const at = file.text.indexOf(path);
    finds.add(
      role,
      endpointName(under(base, path)),
      file,
      file.source.lineAt(Math.max(0, at)),
      ["OpenAPI", verbs.join("/").toUpperCase()].filter(Boolean).join(" "),
    );
  }
  return true;
}

// -------------------------------------------------------------------------------- callers

/** Not paths of a service: files, pages' own parts, and places on a disk. */
const NOT_CALLED =
  /^\/?(?:usr|etc|var|tmp|opt|home|bin|dev|proc|root|mnt|lib|app|src|node_modules|assets?|static|public|images?|img|css|js|fonts?|styles?|scripts?|classes|target|build|dist|wwwroot)\/|\.(?:js|jsx|ts|tsx|mjs|css|scss|png|jpe?g|gif|svg|ico|html?|xml|xsd|wsdl|ya?ml|json|md|txt|pdf|csv|xlsx?|docx?|java|kt|py|sql|sh|jar|zip|tar|gz|woff2?|ttf|map|properties|feature|graphql|njk|hbs|ftl|cshtml|pem|crt|key|log|lock|cs|go|rb)(?:$|[?#])/i;

const ADDRESS = /^[a-z]+:\/\//i;

/** Takes a path in, or the whole address that it turns out to be once its start is known. */
function callPath(finds: Finds, file: SourceFile, index: number, path: string, detail = "") {
  finds.settled(file, path, (text) => {
    const line = file.source.lineAt(index);
    if (ADDRESS.test(text)) {
      readUrls(file, text, line, finds);
      return;
    }
    const name = NOT_CALLED.test(text) ? undefined : endpointName(text);
    if (name && endpointWords(name.key) > 1) finds.uses(name, file, line, detail);
  });
}

const URL_IN_TEXT = /\b(?:https?|wss?|lb|dns|grpcs?):\/\/([^\s"'<>`,;/?#]+)([^\s"'<>`,;?#]*)/gi;
/** Public places that no repository of a group provides. */
const PUBLIC = new RegExp(
  `(?:^|\\.)(?:${[
    "example\\.(?:com|org|net)|w3\\.org|xmlsoap\\.org|json-schema\\.org|schemastore\\.org|schema\\.org|ietf\\.org|oasis-open\\.org|omg\\.org",
    "github\\.(?:com|io)|githubusercontent\\.com|gitlab\\.(?:com|io)|atlassian\\.net|slack\\.com|stackoverflow\\.com|wikipedia\\.org|youtube\\.com|vimeo\\.com",
    "google(?:apis|tagmanager|-analytics)?\\.com|gstatic\\.com|goo\\.gl|amazonaws\\.com|amazon\\.com|cloudfront\\.net",
    "microsoft(?:online)?\\.com|onmicrosoft\\.com|b2clogin\\.com|windows\\.net|azure\\.(?:com|net)|visualstudio\\.com|aka\\.ms",
    "apache\\.org|springframework\\.org|spring\\.io|oracle\\.com|java\\.net|sun\\.com|jboss\\.org|hibernate\\.org|eclipse\\.org|jetbrains\\.com|gradle\\.(?:org|com)|maven\\.org|nuget\\.org",
    "npmjs\\.(?:com|org)|nodejs\\.org|reactjs\\.org|react\\.dev|angular\\.(?:io|dev)|mozilla\\.org|jquery\\.com|unpkg\\.com|jsdelivr\\.net|cloudflare\\.com|fontawesome\\.com|hotjar\\.com",
    "pypi\\.org|python\\.org|ruby-lang\\.org|golang\\.org|go\\.dev|docker\\.(?:com|io)|terraform\\.io|hashicorp\\.com|kubernetes\\.io|k8s\\.io|helm\\.sh",
    "sentry\\.io|sonarcloud\\.io|newrelic\\.com|datadoghq\\.com|splunkcloud\\.com|swagger\\.io|openapis\\.org",
  ].join("|")})(?::\\d+)?$`,
  "i",
);

/** The services and paths that the addresses in a text name. */
export function readUrls(file: SourceFile, text: string, line: number, finds: Finds) {
  finds.settled(file, text, (settled) => {
    // The # of a placeholder is not the one that ends an address.
    for (const [, host = "", path = ""] of settled.replaceAll("#{", "${").matchAll(URL_IN_TEXT)) {
      if (PUBLIC.test(host.replace(/^[^@]*@/, ""))) continue;
      // A placeholder with blanks in it ends the address.
      const shown = host
        .replace(/^[^@]*@/, "")
        .replaceAll("\0", "")
        .replace(/\$?\{+$/, "…");
      finds.uses(serviceName(host), file, line, shown.slice(0, 80));
      const name = NOT_CALLED.test(path) ? undefined : endpointName(path);
      if (name && endpointWords(name.key) > 1) finds.uses(name, file, line, shown.slice(0, 80));
    }
  });
}

/** One string, or several strings and names joined with a plus. */
const JOINED =
  /["'`](?:[^"'`\\\n]|\\.)*["'`](?:\s*\+\s*(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|[A-Za-z_$][\w$.]*(?:\([^()\n]{0,80}\))?))*/y;
/** What a path is often put behind: `limitsUrl + "/check"`. */
const BEFORE = /(?<![\w$.)\]])([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\+\s*$/;
const LONGEST_BEFORE = 120;

/** Strings of the code that look like the address or the path of a service. */
function readCalls(file: SourceFile, finds: Finds, consumed: Set<number>) {
  const { code, strings, lineAt } = file.source;
  let after = 0;
  for (const { at, text } of strings) {
    if (at < after || text.length > 400 || consumed.has(at)) continue;
    if (ADDRESS.test(text)) {
      const url = textOf("`" + text + "`");
      if (url) readUrls(file, url, lineAt(at), finds);
      continue;
    }
    if (!/^(?:\$?\{[^{}]+\}|\$\w+)?\/[\w{$:]|^(?:api|rest|v\d+)\/[\w{$]/.test(text)) continue;
    // `$CI_API_V4_URL/projects/12` in a pipeline is GitLab itself.
    if (/^\$\{?(?:CI|GITLAB)_/.test(text)) continue;
    JOINED.lastIndex = at - 1;
    const expression = JOINED.exec(code)?.[0];
    const path = textOf(expression ?? "`" + text + "`");
    after = at + (expression?.length ?? 0) - 1;
    if (path === undefined || /\s/.test(path)) continue;
    const start = BEFORE.exec(code.slice(Math.max(0, at - 1 - LONGEST_BEFORE), at - 1))?.[1];
    callPath(finds, file, at, (start ? reference(start) : "") + path);
  }
}

export function readEndpoints(file: SourceFile, finds: Finds) {
  if (file.language.role !== "code") return;
  const consumed = new Set<number>();
  readAnnotations(file, finds, consumed);
  readRoutes(file, finds, consumed);
  readFileRoute(file, finds);
  readCalls(file, finds, consumed);
}
