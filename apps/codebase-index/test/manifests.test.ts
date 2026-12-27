import { describe, expect, it } from "vitest";
import { analyse, findings } from "./analyse";

describe("the packages that a repository publishes and uses", () => {
  it("are read from Maven, with what a file takes from its properties and its parent", () => {
    const { found, facts } = analyse({
      "pom.xml": `<project>
  <parent>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-parent</artifactId>
    <version>3.5.0</version>
  </parent>
  <groupId>com.acme.pay</groupId>
  <artifactId>limits</artifactId>
  <version>2.4.0-SNAPSHOT</version>
  <properties>
    <java.version>1.8</java.version>
    <common.version>1.2</common.version>
  </properties>
  <dependencies>
    <dependency>
      <groupId>com.acme</groupId>
      <artifactId>common</artifactId>
      <version>\${common.version}</version>
    </dependency>
    <dependency>
      <groupId>\${project.groupId}</groupId>
      <artifactId>limits-client</artifactId>
      <version>\${unknown.version}</version>
      <scope>test</scope>
    </dependency>
  </dependencies>
</project>`,
    });
    expect(found).toEqual([
      "uses package org.springframework.boot:spring-boot-starter-parent [parent 3.5.0] at pom.xml:2",
      "provides package com.acme.pay:limits [2.4.0-SNAPSHOT] at pom.xml:8",
      "uses package java [8] at pom.xml:11",
      "uses package com.acme:common [1.2] at pom.xml:15",
      "uses package com.acme.pay:limits-client [test] at pom.xml:20",
    ]);
    expect(facts.frameworks).toEqual(["Spring Boot 3.5.0"]);
  });

  it("are read from Gradle, whose projects are called as their folders", () => {
    const { found } = analyse({
      "settings.gradle.kts": `rootProject.name = "limits"\ninclude("client")`,
      "build.gradle.kts": `plugins {
  id("org.springframework.boot") version "3.5.0"
}
group = "com.acme.pay"
kotlin { jvmToolchain(21) }
dependencies {
  implementation("com.acme:common:1.2")
  implementation(project(":client"))
  testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")
  implementation(group = "com.acme", name = "audit", version = "0.9")
}`,
      "client/build.gradle.kts": `dependencies { api(libs.common) }`,
      "gradle/libs.versions.toml": `[versions]\nledger = "4.1"\n[libraries]\nledger = { module = "com.acme:ledger", version.ref = "ledger" }\n[plugins]\nboot = { id = "com.acme.build", version = "7" }`,
    });
    expect(found.filter((line) => line.startsWith("provides"))).toEqual([
      "provides package com.acme.pay:limits at build.gradle.kts:1",
      "provides package com.acme.pay:client at client/build.gradle.kts:1",
    ]);
    expect(found.filter((line) => line.startsWith("uses"))).toEqual([
      "uses package org.springframework.boot [3.5.0 plugin] at build.gradle.kts:2",
      "uses package java [21] at build.gradle.kts:5",
      "uses package com.acme:common [1.2] at build.gradle.kts:7",
      "uses package org.junit.jupiter:junit-jupiter [5.11.0 test] at build.gradle.kts:9",
      "uses package com.acme:audit [0.9] at build.gradle.kts:10",
      "uses package com.acme:ledger [4.1] at gradle/libs.versions.toml:4",
      "uses package com.acme.build [7 plugin] at gradle/libs.versions.toml:6",
    ]);
  });

  it("are read from npm, but not from the copies that npm has installed", () => {
    const manifest = {
      name: "@acme/limits-ui",
      version: "3.0.0",
      engines: { node: ">=24" },
      dependencies: { "@acme/design": "^2.1.0", react: "19.1.0" },
      devDependencies: { vitest: "5.1.2" },
    };
    const { found, facts } = analyse({
      "package.json": JSON.stringify(manifest, null, 2),
      "web/lib/left-pad/package.json": JSON.stringify({
        ...{ name: "left-pad", version: "1.0.0", dependencies: { x: "1" } },
        _resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
      }),
      "broken/package.json": "{ name: ",
    });
    expect(found).toEqual([
      "provides package @acme/limits-ui [3.0.0] at package.json:2",
      "uses package node [>=24] at package.json:4",
      "uses package @acme/design [^2.1.0] at package.json:8",
      "uses package react [19.1.0] at package.json:9",
      "uses package vitest [5.1.2 dev] at package.json:12",
    ]);
    expect(facts.frameworks).toEqual(["React 19.1.0"]);
  });

  it("are read from .NET", () => {
    expect(
      findings(
        "src/Limits.Client/Limits.Client.csproj",
        `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><PackageId>Acme.Limits.Client</PackageId></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Acme.Common" Version="1.2.0" />
    <PackageReference Include="Acme.Audit"><Version>0.9.0</Version></PackageReference>
  </ItemGroup>
</Project>`,
      ),
    ).toEqual([
      "uses package dotnet [net9.0]",
      "provides package Acme.Limits.Client",
      "uses package Acme.Common [1.2.0]",
      "uses package Acme.Audit [0.9.0]",
    ]);
    expect(findings("src/Limits/Limits.csproj", "<Project/>")).toEqual(["provides package Limits"]);
    const versioned = "<Project><PropertyGroup><Version>2.4.0</Version></PropertyGroup></Project>";
    expect(findings("Limits.csproj", versioned)).toEqual(["provides package Limits [2.4.0]"]);
  });

  it("are read from Python", () => {
    expect(
      findings(
        "pyproject.toml",
        `[project]
name = "limits"
requires-python = ">=3.12"
dependencies = [
  "acme-common>=1.2",
  "fastapi[standard]==0.115.0",
]
[project.optional-dependencies]
dev = ["pytest"]
[tool.other]
dependencies = ["nothing"]`,
      ),
    ).toEqual([
      "provides package limits",
      "uses package python [>=3.12]",
      "uses package acme-common [>=1.2]",
      "uses package fastapi [==0.115.0]",
      "uses package pytest",
    ]);
    expect(
      findings(
        "pyproject.toml",
        `[tool.poetry]\nname = "limits"\n[tool.poetry.dependencies]\npython = "^3.12"\nacme-common = "^1.2"`,
      ),
    ).toEqual([
      "provides package limits",
      "uses package python [^3.12]",
      "uses package acme-common [^1.2]",
    ]);
    expect(
      findings(
        "requirements.txt",
        "# common\nacme-common==1.2\n-r other.txt\nflask >= 3 ; python_version > '3'",
      ),
    ).toEqual(["uses package acme-common [==1.2]", "uses package flask [>=3]"]);
    expect(
      findings("setup.py", `setup(name="limits", install_requires=["acme-common>=1.2"])`),
    ).toEqual(["provides package limits", "uses package acme-common [>=1.2]"]);
  });

  it("are read from Go, Rust, Ruby, PHP, sbt and Helm", () => {
    expect(
      findings(
        "go.mod",
        "module example.com/pay/limits\n\ngo 1.25\n\nrequire (\n\texample.com/common v1.2.0\n\texample.com/deep v0.1.0 // indirect\n)\nrequire example.com/audit v0.9.0\n",
      ),
    ).toEqual([
      "provides package example.com/pay/limits",
      "uses package go [1.25]",
      "uses package example.com/common [v1.2.0]",
      "uses package example.com/audit [v0.9.0]",
    ]);
    expect(
      findings(
        "Cargo.toml",
        `[package]\nname = "limits"\n[dependencies]\naxum = "0.8"\nserde = { version = "1.0" }`,
      ),
    ).toEqual(["provides package limits", "uses package axum [0.8]", "uses package serde [1.0]"]);
    expect(findings("Gemfile", `ruby "3.4"\ngem "rails", "~> 8.0"\n# gem "none"`)).toEqual([
      "uses package ruby [3.4]",
      "uses package rails [~>8.0]",
    ]);
    expect(
      findings(
        "composer.json",
        `{"name":"acme/limits","require":{"php":">=8.3","acme/common":"^1.2"}}`,
      ),
    ).toEqual([
      "provides package acme/limits",
      "uses package php [>=8.3]",
      "uses package acme/common [^1.2]",
    ]);
    expect(
      findings(
        "build.sbt",
        `name := "limits"\norganization := "com.acme"\nlibraryDependencies += "com.acme" %% "common" % "1.2"`,
      ),
    ).toEqual(["provides package com.acme:limits", "uses package com.acme:common [1.2]"]);
    expect(
      findings(
        "chart/Chart.yaml",
        "apiVersion: v2\nname: limits\nversion: 0.3.0\ndependencies:\n  - name: acme-service\n    version: 5.0.0\n",
      ),
    ).toEqual(["provides package limits [0.3.0]", "uses package acme-service [5.0.0]"]);
  });

  it("have the version of a language that a file alone states", () => {
    expect(findings(".nvmrc", "v24.1.0\n")).toEqual(["uses package node [24.1.0]"]);
    expect(findings(".tool-versions", "java 21\nnodejs 24\nterraform 1.9\n")).toEqual([
      "uses package java [21]",
      "uses package node [24]",
    ]);
  });
});
