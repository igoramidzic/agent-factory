import { describe, expect, it } from "vitest";
import { findings } from "./analyse";

describe("the tables of a repository", () => {
  it("are read from migrations and other SQL", () => {
    expect(
      findings(
        "db/V1__limits.sql",
        `-- create table ignored (id int);
CREATE TABLE IF NOT EXISTS pay.limits (id bigint, account_id bigint REFERENCES pay.accounts(id));
CREATE OR REPLACE VIEW open_limits AS
WITH recent AS (SELECT * FROM limit_changes WHERE at IS DISTINCT FROM since)
SELECT extract(day FROM recent.at) FROM recent JOIN limit_rules ON true;
INSERT INTO audit_log VALUES ('delete from nowhere');`,
      ),
    ).toEqual([
      "provides table pay.limits",
      "uses table pay.accounts",
      "provides table open_limits [view]",
      "uses table limit_changes",
      "uses table limit_rules",
      "uses table audit_log [writes]",
    ]);
  });

  it("are read when their names are in quotes, as tools write them", () => {
    expect(
      findings(
        "migrations/0011_limits.sql",
        `CREATE TABLE "limit_versions" (
\t"id" uuid PRIMARY KEY,
\t"state" text DEFAULT 'delete from nowhere'
);
--> statement-breakpoint
ALTER TABLE "limit_versions" ADD FOREIGN KEY ("by") REFERENCES "public"."accounts"("id");
CREATE TABLE \`limit_rules\` (id int);
CREATE TABLE pay."Holds" (id int);
CREATE TRIGGER keep BEFORE DELETE ON "limit_versions" EXECUTE FUNCTION refuse_change();
SELECT * FROM audit_log WHERE said = "delete from nowhere";`,
      ),
    ).toEqual([
      "provides table limit_versions",
      "uses table public.accounts",
      "provides table limit_rules",
      "provides table pay.Holds",
      "uses table refuse_change",
      "uses table audit_log",
    ]);
  });

  it("are read from statements in the code, and not from sentences", () => {
    expect(
      findings(
        "src/Limits.java",
        `class Limits {
  String a = "SELECT l.id FROM PAY.LIMITS l JOIN limit_rules r ON r.id = l.rule_id";
  String b = "update limit_usage set used = used + 1 where id = ?";
  String c = "Please select a user from the list below";
  String d = "Update the settings from the menu";
}`,
      ),
    ).toEqual([
      "uses table PAY.LIMITS",
      "uses table limit_rules",
      "uses table limit_usage [writes]",
    ]);
    expect(
      findings(
        "LIMITS.cbl",
        `       PROGRAM-ID. LIMITS.\n           EXEC SQL\n             SELECT USED INTO :WS-USED FROM PAYDB.LIMIT_USAGE\n           END-EXEC.`,
      ),
    ).toEqual(["uses table PAYDB.LIMIT_USAGE"]);
  });

  it("are read past a statement that somebody has commented out, however long", () => {
    const old = "  select x.id, x.name from old_accounts x where x.id = 1;\n".repeat(1700);
    const started = performance.now();
    expect(
      findings("db/load.sql", `insert into holds select * from accounts\n/*\n${old}*/\n;`),
    ).toEqual(["uses table holds [writes]", "uses table accounts"]);
    // It takes some milliseconds, and took seconds.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("are read from a merge, with into and without", () => {
    for (const merge of ["merge into holds h", "MERGE holds AS h", "merge\n  into holds h"])
      expect(findings("db/load.sql", `${merge} using accounts a on (h.id = a.id);`), merge).toEqual(
        ["uses table holds [writes]"],
      );
    // In a text, and where it says how to join or what to do with the parts of a table, it is none.
    expect(
      findings("src/chats.ts", 'db.query(`SELECT id AS "merge request" FROM published`);'),
    ).toEqual(["uses table published"]);
    expect(
      findings(
        "db/report.sql",
        "select * from holds inner merge join accounts on id = account option (merge join);\nalter table audit merge partitions p1, p2;",
      ),
    ).toEqual(["uses table holds", "uses table accounts", "uses table audit"]);
  });

  it("are read from files in capitals, and not from tests", () => {
    const sql = "create table limits (id int);";
    for (const path of ["db/CREDIT.sql", "db/V2__add_AUDIT.sql"])
      expect(findings(path, sql), path).toEqual(["provides table limits"]);
    const mapped = `@Table(name = "limits") class Limit {}`;
    expect(findings("src/LIMIT.java", mapped)).toEqual(["uses table limits"]);
    // Maven runs what is called like this as integration tests.
    for (const path of ["src/LimitServiceIT.java", "src/CloseIBANIT.kt"])
      expect(findings(path, mapped), path).toEqual([]);
  });

  it("are read from the ways that mappers name them", () => {
    expect(
      findings(
        "src/Limit.java",
        `@Entity\n@Table(name = "limits", schema = "pay")\nclass Limit {}\nclass Calls { void a() { call.withProcedureName("close_limits"); } }`,
      ),
    ).toEqual(["uses table limits", "uses table close_limits"]);
    expect(findings("limits.py", `class Limit(Base):\n    __tablename__ = "limits"`)).toEqual([
      "uses table limits",
    ]);
    expect(
      findings(
        "Limits.cs",
        `modelBuilder.Entity<Limit>().ToTable("limits");\n[Table("limit_rules")]`,
      ),
    ).toEqual(["uses table limits", "uses table limit_rules"]);
    expect(
      findings("db/001.js", `exports.up = (knex) => knex.schema.createTable("limits", b);`),
    ).toEqual(["provides table limits"]);
    expect(
      findings("db/001.rb", `create_table :limits do |t|\nend\ncreate_table "limit_rules"`),
    ).toEqual([]);
  });

  it("are read from Liquibase and MyBatis", () => {
    expect(
      findings(
        "db/changelog.xml",
        `<databaseChangeLog><changeSet><createTable tableName="limits"/><insert tableName="limit_rules"/></changeSet></databaseChangeLog>`,
      ),
    ).toEqual(["provides table limits", "uses table limit_rules"]);
    expect(
      findings(
        "db/changelog.yaml",
        `databaseChangeLog:\n  - changeSet:\n      changes:\n        - createTable:\n            remarks: x\n            tableName: limits\n`,
      ),
    ).toEqual(["provides table limits"]);
    expect(
      findings(
        "src/LimitMapper.xml",
        `<mapper namespace="a"><select id="all">SELECT * FROM limits WHERE id = #{id}</select></mapper>`,
      ),
    ).toEqual(["uses table limits"]);
  });
});
