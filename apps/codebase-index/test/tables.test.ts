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
