import { describe, expect, it } from "vitest";
import { analyse } from "./analyse";

/** `LimitService:3`: what a file declares, and in which line. */
const declared = (path: string, text: string) => {
  const { names, lines } = analyse({ [path]: text }).files.get(path)!;
  return names.map((name, index) => `${name}:${lines[index]}`);
};

describe("what a file declares", () => {
  it.each([
    [
      "Limits.java",
      `// class Hidden
@Service
public class LimitService<T> extends Base {
  private final Clock clock = new Clock();
  public LimitService(Clock clock) { this.clock = clock; }
  public Optional<Limit> find(String id) {
    if (id == null) return Optional.empty();
    String text = "class NotThis {";
    return repository.findById(id);
  }
}
interface Limits {
  Limit byId(long id);
  void close(Limit limit);
}
record Limit(long id) {}
enum Kind { DAILY }`,
      ["LimitService:3", "find:6", "Limits:12", "byId:13", "close:14", "Limit:16", "Kind:17"],
    ],
    [
      "Limits.kt",
      `data class Limit(val id: Long)\nobject Limits {\n  suspend fun <T> find(id: Long): T = TODO()\n}\nfun Limit.isOpen() = true\ntypealias Ids = List<Long>`,
      ["Limit:1", "Limits:2", "find:3", "isOpen:5", "Ids:6"],
    ],
    [
      "Limits.cs",
      `namespace Acme;\npublic sealed class LimitService\n{\n    public async Task<Limit> FindAsync(string id)\n    {\n        return await repository.Find(id);\n    }\n}\npublic record struct Limit(long Id);`,
      ["LimitService:2", "FindAsync:4", "Limit:9"],
    ],
    [
      "limits.ts",
      `export interface Limit { id: string }\nexport type Kind = "daily";\nexport const find = async (id: string) => {\n  const inner = () => id;\n  return inner();\n};\nexport default function check() {}\nclass Limits {\n  async read(id: string): Promise<Limit> {\n    if (id) {\n    }\n  }\n}\nconst most = 5;`,
      ["Limit:1", "Kind:2", "find:3", "check:7", "Limits:8", "read:9"],
    ],
    [
      "limits.py",
      `"""class Hidden"""\nclass Limits:\n    async def find(self, id):\n        pass\n\ndef check(): ...`,
      ["Limits:2", "find:3", "check:6"],
    ],
    [
      "limits.go",
      `package limits\n\ntype Limit struct{}\n\nfunc (l *Limit) Open() bool { return true }\n\nfunc Find(id string) (*Limit, error) {\n}`,
      ["Limit:3", "Open:5", "Find:7"],
    ],
    [
      "limits.rb",
      `module Pay\n  class Limit < Base\n    def open?\n    end\n    def self.find(id)\n    end`,
      ["Pay:1", "Limit:2", "open?:3", "find:5"],
    ],
    [
      "limits.rs",
      `pub struct Limit<'a> {}\nimpl Limit<'_> { pub fn open(&self) {} }`,
      ["Limit:1", "open:2"],
    ],
    [
      "limits.sql",
      `CREATE TABLE pay.limits (id int);\ncreate or replace procedure close_limits as`,
      ["limits:1", "close_limits:2"],
    ],
    [
      "limits.proto",
      `service Limits { rpc Check (Request) returns (Reply); }\nmessage Request {}`,
      ["Limits:1", "Check:1", "Request:2"],
    ],
    ["LIMITS.cbl", `       IDENTIFICATION DIVISION.\n       PROGRAM-ID. LIMITS01.`, ["LIMITS01:2"]],
  ])("is read from %s", (path, text, names) => {
    expect(declared(path, text)).toEqual(names);
  });

  it("is limited, so that a generated file does not count for all", () => {
    const text = Array.from({ length: 200 }, (_, n) => `class Type${n} {}`).join("\n");
    expect(declared("Types.java", text)).toHaveLength(80);
  });
});
