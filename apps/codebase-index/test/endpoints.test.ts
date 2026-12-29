import { describe, expect, it } from "vitest";
import { analyse, findings } from "./analyse";

describe("the endpoints that a repository answers", () => {
  it("are read from the definition of an interface, whatever its file is called", () => {
    const definition = "openapi: 3.0.0\npaths:\n  /limits/check:\n    post: {}\n";
    for (const path of [
      "openapi.yaml",
      "openapi-spec.yaml",
      "src/main/resources/limits.spec.yml",
      "LimitsSpec.yaml",
      "specs/limits.yaml",
      "api/spec/limits.yaml",
    ])
      expect(findings(path, definition), path).toEqual([
        "provides endpoint /limits/check [OpenAPI POST]",
      ]);
    // Tests have definitions as well, and these are only imitated.
    for (const path of ["src/test/resources/openapi-spec.yaml", "e2e/specs/limits.yaml"])
      expect(findings(path, definition), path).toEqual([]);
  });

  it("are read from Spring, with what stands on the class and on the method", () => {
    const { found } = analyse({
      "src/LimitController.java": `
@RestController
@RequestMapping("/limits/v1")
@PreAuthorize("hasRole('/not/a/path')")
public class LimitController {
  private static final String HISTORY = "/{id}/history";

  @PostMapping("/check")
  public Result check(@RequestBody Check check) { return null; }

  @GetMapping(HISTORY)
  public List<Entry> history(@PathVariable String id) { return null; }

  @RequestMapping(value = {"/rules", "/ceilings"}, method = RequestMethod.PUT)
  public void both() {}
}`,
    });
    expect(found).toEqual([
      "provides endpoint /limits/v1/check [POST] at src/LimitController.java:8",
      "provides endpoint /limits/v1/{id}/history [GET] at src/LimitController.java:11",
      "provides endpoint /limits/v1/rules [PUT] at src/LimitController.java:14",
      "provides endpoint /limits/v1/ceilings [PUT] at src/LimitController.java:14",
    ]);
  });

  it("are read from JAX-RS, ASP.NET and NestJS", () => {
    expect(
      findings(
        "src/LimitResource.java",
        `@Path("/limits")\npublic class LimitResource {\n  @GET\n  @Path("/{id}/usage")\n  public Usage usage() {}\n}`,
      ),
    ).toEqual(["provides endpoint /limits/{id}/usage"]);
    expect(
      findings(
        "Controllers/LimitsController.cs",
        `[ApiController]
[Route("api/[controller]")]
public class LimitsController : ControllerBase
{
    [HttpGet("{id}/usage")]
    public IActionResult Usage(int id) => Ok();
    [HttpPost, Route("check")]
    public IActionResult Check() => Ok();
    [HttpGet("~/usage/limits")]
    public IActionResult Status() => Ok();
}`,
      ),
    ).toEqual([
      "provides endpoint /api/Limits/{id}/usage [GET]",
      "provides endpoint /api/Limits [POST]",
      "provides endpoint /api/Limits/check",
      "provides endpoint /usage/limits [GET]",
    ]);
    expect(
      findings(
        "src/limits.controller.ts",
        `@Controller('limits')\nexport class LimitsController {\n  @Get(':id/usage')\n  usage() {}\n}`,
      ),
    ).toEqual(["provides endpoint /limits/:id/usage [GET]"]);
  });

  it("are read from the routers of JavaScript, Python, Go and .NET", () => {
    expect(
      findings(
        "src/routes.ts",
        `router.get("/limits/:id", show);\napp.post<Body>('/limits/check', check);\nconst v2 = app.basePath("/v2");\nv2.delete("/limits/rules", remove);`,
      ),
    ).toEqual([
      "provides endpoint /limits/:id [GET]",
      "provides endpoint /limits/check [POST]",
      "provides endpoint /v2/limits/rules [DELETE]",
    ]);
    expect(
      findings(
        "app/limits.py",
        `router = APIRouter(prefix="/limits")\n\n@router.post("/check")\nasync def check(): ...\n\n@app.route("/reports/daily")\ndef daily(): ...`,
      ),
    ).toEqual(["provides endpoint /limits/check [POST]", "provides endpoint /reports/daily"]);
    expect(
      findings(
        "main.go",
        `mux.HandleFunc("GET /limits/{id}/usage", usage)\nv1 := r.Group("/v1")\nv1.POST("/limits/check", check)`,
      ),
    ).toEqual([
      "provides endpoint /limits/{id}/usage [GET]",
      "provides endpoint /v1/limits/check [POST]",
    ]);
    expect(findings("Program.cs", `app.MapPost("/limits/check", Check);`)).toEqual([
      "provides endpoint /limits/check [POST]",
    ]);
    expect(findings("src/app/api/limits/[id]/usage/route.ts", "export const GET = 1;")).toEqual([
      "provides endpoint /api/limits/{}/usage",
    ]);
  });

  it("are read from an OpenAPI definition, which can also be one of somebody else", () => {
    const definition = `openapi: 3.0.0
servers: [{ url: "https://pay.example.com/pay/v1" }]
paths:
  /limits/check:
    post: {}
    get: {}
`;
    expect(findings("openapi.yaml", definition)).toEqual([
      "provides endpoint /pay/v1/limits/check [OpenAPI GET/POST]",
    ]);
    expect(findings("clients/limits/openapi.yaml", definition)).toEqual([
      "uses endpoint /pay/v1/limits/check [OpenAPI GET/POST]",
    ]);
    expect(
      findings("swagger.json", `{"swagger":"2.0","basePath":"/v2","paths":{"/limits/rules":{}}}`),
    ).toEqual(["provides endpoint /v2/limits/rules [OpenAPI]"]);
  });
});

describe("the endpoints and services that a repository calls", () => {
  it("are read from declared clients", () => {
    expect(
      findings(
        "src/LimitClient.java",
        `@FeignClient(name = "payment-limits", url = "\${limits.url:http://payment-limits:8080/limits}", path = "/limits/v1")
public interface LimitClient {
  @PostMapping("/check")
  Result check(@RequestBody Check check);
}`,
      ),
    ).toEqual([
      "uses service payment-limits [Feign client, payment-limits:8080]",
      "uses endpoint /limits/v1/check [POST]",
    ]);
    expect(
      findings(
        "src/LimitApi.kt",
        `interface LimitApi {\n  @GET("limits/v1/usage")\n  suspend fun usage(): Usage\n}`,
      ),
    ).toEqual(["uses endpoint /limits/v1/usage [GET]"]);
  });

  it("are read from the addresses and paths in strings", () => {
    expect(
      findings(
        "src/limits.ts",
        `const base = process.env.LIMITS_URL ?? "https://payment-limits.pay.acme.io/limits/v1";
await fetch(\`\${base}/accounts/\${id}/usage\`);
await http.get("/limits/v1/rules/" + id);
await fetch("https://fonts.googleapis.com/css2/family/x");
import "/assets/limits/logo.png";
const text = "and/or";`,
      ),
    ).toEqual([
      // One word can be anybody's, so "/limits/v1" is no endpoint.
      "uses service payment-limits [payment-limits.pay.acme.io]",
      "uses endpoint /accounts/{}/usage",
      "uses endpoint /limits/v1/rules/{}",
    ]);
  });

  it("are put together from constants of other files and from settings", () => {
    const { found } = analyse({
      "src/Client.java": `class Client {
  @Value("\${limits.base-url}") private String baseUrl;
  void call() {
    rest.post(baseUrl + "/check", body);
    rest.get(Paths.ROOT + "/usage/daily");
    rest.get(unknown() + "/ceilings/of/accounts");
  }
}`,
      "src/client.ts": `const limits = "http://limits-v2.internal/limits/v2";\nfetch(\`\${limits}/check/\${id}\`);`,
      "src/Paths.java": `class Paths {\n  static final String ROOT = "/limits/v1";\n  static final String RULES = ROOT + "/rules";\n}`,
      "src/main/resources/application.yml": `limits:\n  base-url: http://payment-limits.internal:8080/limits/v1\n`,
      // One environment does not decide for all.
      "src/main/resources/application-dev.yml": `limits:\n  base-url: http://other-limits.internal\n`,
    });
    expect(found).toEqual([
      "uses endpoint /limits/v1/check [payment-limits.internal:8080] at src/Client.java:4",
      "uses endpoint /limits/v1/usage/daily at src/Client.java:5",
      "uses endpoint /ceilings/of/accounts at src/Client.java:6",
      "uses service limits-v2 [limits-v2.internal] at src/client.ts:1",
      "uses endpoint /limits/v2/check/{} [limits-v2.internal] at src/client.ts:2",
      "uses endpoint /limits/v1/rules at src/Paths.java:3",
      "uses service payment-limits [payment-limits.internal:8080] at src/main/resources/application.yml:2",
      "uses service other-limits [other-limits.internal] at src/main/resources/application-dev.yml:2",
    ]);
  });

  it("are read from addresses that are filled in when they are called", () => {
    expect(
      findings(
        "src/Limits.scala",
        'val url = "http://payment-limits-#{env}.core-#{env}.internal"\nhttp("Check").post(url + "/limits/v1/check")',
      ),
    ).toEqual([
      "uses service payment-limits [payment-limits-${env}.core-${env}.internal]",
      "uses endpoint /limits/v1/check [payment-limits-${env}.core-${env}.internal]",
    ]);
  });

  it("are those behind a gateway, also when it answers the same word itself", () => {
    expect(
      analyse({
        "src/routes.ts": `app.get("/accounts", list); app.get("/holds/daily", holds);`,
        "src/ledger.ts": `fetch("/ledger/v1/accounts"); fetch("/ledger/holds/daily");`,
      }).found,
    ).toEqual([
      "provides endpoint /accounts [GET] at src/routes.ts:1",
      "provides endpoint /holds/daily [GET] at src/routes.ts:1",
      "uses endpoint /ledger/v1/accounts at src/ledger.ts:1",
    ]);
  });

  it("are a website and no service where the address is only a domain", () => {
    expect(
      findings(
        "src/links.ts",
        `const site = "https://limits.app"; const by = "https://acme.com/a";`,
      ),
    ).toEqual(["uses service limits.app [limits.app]", "uses service acme.com [acme.com]"]);
  });

  it("are not those that it answers itself, those of tests, or places on a disk", () => {
    expect(
      analyse({
        "src/routes.ts": `app.post("/limits/v1/check", check);`,
        "src/self.ts": `fetch("/limits/v1/check"); open("/etc/limits/config"); load("/static/limits/a.js");`,
        "test/limits.test.ts": `fetch("https://payment-limits.acme.io/accounts/usage/all")`,
        "src/__mocks__/a.ts": `app.get("/accounts/usage/all", all)`,
      }).found,
    ).toEqual(["provides endpoint /limits/v1/check [POST] at src/routes.ts:1"]);
  });
});
