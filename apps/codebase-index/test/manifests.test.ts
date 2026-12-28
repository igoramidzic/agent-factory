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

  it("take what a Maven module leaves to the parent beside it", () => {
    const pom = (name: string, more: string) =>
      `<project><groupId>com.acme</groupId><artifactId>${name}</artifactId>${more}</project>`;
    const needs = (name: string, version: string) =>
      `<dependency><groupId>com.acme</groupId><artifactId>${name}</artifactId><version>\${${version}}</version></dependency>`;
    const { found } = analyse({
      "client/pom.xml": pom(
        "client",
        `<dependencies>${needs("audit", "audit.version")}${needs("mail", "mail.version")}${needs("none", "none.version")}</dependencies>`,
      ),
      "pom.xml": pom(
        "parent",
        "<properties><audit.version>1.4</audit.version><mail.version>1</mail.version></properties>",
      ),
      // Two files that do not agree tell nothing about a third.
      "other/pom.xml": pom("other", "<properties><mail.version>2</mail.version></properties>"),
    });
    expect(found.filter((line) => line.startsWith("uses"))).toEqual([
      "uses package com.acme:audit [1.4] at client/pom.xml:1",
      "uses package com.acme:mail at client/pom.xml:1",
      "uses package com.acme:none at client/pom.xml:1",
    ]);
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

  describe("of Gradle", () => {
    const published = (files: Record<string, string>) =>
      analyse(files)
        .found.filter((line) => line.startsWith("provides"))
        .map((line) => line.replace(/^provides package | at \S+$/g, ""));

    it("have the group that a plugin of the same build gives them", () => {
      expect(
        published({
          "settings.gradle.kts": `rootProject.name = "limits"\ninclude("utils", "app", "both")`,
          "buildSrc/src/main/kotlin/library.gradle.kts": `plugins { \`maven-publish\` }\ngroup = "com.acme.lib"`,
          "buildSrc/src/main/kotlin/common.gradle.kts": `plugins { kotlin("jvm") }`,
          "buildSrc/src/main/kotlin/acme.both.gradle.kts": `plugins {\n  id("common")\n  id("library")\n}`,
          "utils/build.gradle.kts": `plugins {\n  \`library\`\n}`,
          "app/build.gradle.kts": `plugins { id("common") }`,
          "both/build.gradle.kts": `plugins { id("acme.both") }`,
        }),
      ).toEqual(["acme.both", "com.acme.lib:utils", "com.acme.lib:both"]);
      expect(
        published({
          "build.gradle": `apply from: "$rootDir/gradle/publish.gradle"`,
          "gradle/publish.gradle": "project.group = 'com.acme.old'",
        }),
      ).toEqual(["com.acme.old:shop"]);
    });

    it("are not looked for in a circle", () => {
      expect(
        published({
          "build.gradle": "apply from: 'gradle/common.gradle'",
          "gradle/common.gradle": "apply from: 'more/common.gradle'\napply from: 'publish.gradle'",
          "gradle/publish.gradle": "apply from: 'common.gradle'",
        }),
      ).toEqual([]);
    });

    it("are plugins too, called as their scripts", () => {
      const { found } = analyse({
        "conventions/src/main/kotlin/com.acme.java-conventions.gradle.kts": `plugins { java }`,
        "conventions/src/main/kotlin/com/acme/kotlin-conventions.gradle.kts": `package com.acme\nplugins { id("com.acme.java-conventions") }`,
        "gradle/com.acme.local.gradle": "apply plugin: 'java'",
      });
      expect(found).toEqual([
        "provides package com.acme.java-conventions at conventions/src/main/kotlin/com.acme.java-conventions.gradle.kts:1",
        "provides package com.acme.kotlin-conventions at conventions/src/main/kotlin/com/acme/kotlin-conventions.gradle.kts:1",
      ]);
    });

    it("have the group that the code of a plugin gives them, by the name of a constant", () => {
      expect(
        published({
          "settings.gradle.kts": `includeBuild("build-logic")\ninclude("audit-log", "sample")`,
          "build-logic/build.gradle.kts": `gradlePlugin {
  plugins {
    create("library") {
      id = "acme.library"
      implementationClass = "com.acme.build.LibraryPlugin"
    }
  }
}`,
          "build-logic/src/main/kotlin/com/acme/build/Conventions.kt": `package com.acme.build
internal const val COMMON_GROUP: String = "com.acme.common"
internal fun Project.identity() {
    group = COMMON_GROUP
    tasks.register("all") {
        group = "build"
    }
}`,
          "audit-log/build.gradle.kts": `plugins { id("acme.library") }`,
          "sample/build.gradle.kts": `plugins { java }`,
        }),
      ).toEqual(["acme.library", "com.acme.common:audit-log"]);
    });

    it("have the group and name that they are published under", () => {
      expect(
        published({
          "settings.gradle.kts": `rootProject.name = "limits"\ninclude("lib")`,
          "lib/build.gradle.kts": `publishing {
  publications {
    create<MavenPublication>("gpr") {
      groupId = "com.acme.pay"
      artifactId = "limits-client"
    }
  }
}`,
        }),
      ).toEqual(["com.acme.pay:limits-client"]);
    });

    it("have the group of the properties, and are called as the repository without any settings", () => {
      expect(
        published({
          "gradle.properties": "org.gradle.caching=true\ngroup = com.acme.pay\n",
          "build.gradle": "plugins { id 'java' }",
        }),
      ).toEqual(["com.acme.pay:shop"]);
    });

    it("go by the settings that are nearest to them", () => {
      expect(
        published({
          "settings.gradle": "rootProject.name = 'shop'",
          "build.gradle": "group = 'com.acme'",
          "libs/kotlin/settings.gradle.kts": `rootProject.name = "shop-kotlin"`,
          "libs/kotlin/build.gradle.kts": `group = "com.acme.kotlin"`,
        }),
      ).toEqual(["com.acme:shop", "com.acme.kotlin:shop-kotlin"]);
    });

    it("do not have the group of a task", () => {
      expect(
        published({
          "build.gradle": `tasks.register('pull') {\n  group = 'helper'\n}`,
          "client/build.gradle": `tasks.register('pull') {\n  group = 'helper'\n}\ngroup 'limits'`,
        }),
      ).toEqual(["limits:client"]);
    });

    it("say which version they need, wherever the build keeps it", () => {
      const { found } = analyse({
        "gradle.properties": "ledgerVersion=4.1\n",
        "gradle/libs.versions.toml": `[versions]\njava-version = "21"\nkotest = "6.0"`,
        "build.gradle": `ext {
  auditVersion = '0.9'
  set('mailVersion', "2.0")
}
def versions = [
  junit: '5.11.0',
]
dependencies {
  implementation "com.acme:audit:$auditVersion"
  implementation "com.acme:mail:\${mailVersion}"
  implementation 'com.acme:ledger:' + ledgerVersion
  testImplementation "org.junit.jupiter:junit-jupiter:\${versions.junit}"
  implementation group: 'com.acme', name: 'rates', version: rootProject.ext.auditVersion
  implementation "com.acme:unknown:$unknownVersion"
}`,
        "old/build.gradle": "sourceCompatibility = JavaVersion.toVersion(javaVersion)",
        "client/build.gradle.kts": `val faxVersion = "1.0"
plugins { id("com.acme.build") version ledgerVersion }
kotlin { jvmToolchain(libs.versions.java.version.get().toInt()) }
dependencies {
  api("com.acme:fax:$faxVersion")
  testImplementation("io.kotest:kotest-runner:\${libs.versions.kotest.get()}")
}`,
        // Another project has its own version, which says nothing about a third.
        "server/build.gradle.kts": `val faxVersion = "3.0"\ndependencies { api("com.acme:telex:$faxVersion") }`,
        "third/build.gradle.kts": `dependencies { api("com.acme:pager:$faxVersion") }`,
        // What stands beside a name is not always its version.
        "fourth/build.gradle.kts": `attributes("jdkVersion", "Build-Jdk-Spec")\nkotlin { jvmToolchain(jdkVersion) }`,
      });
      expect(found).toEqual([
        "uses package com.acme:audit [0.9] at build.gradle:9",
        "uses package com.acme:mail [2.0] at build.gradle:10",
        "uses package com.acme:ledger [4.1] at build.gradle:11",
        "uses package org.junit.jupiter:junit-jupiter [5.11.0 test] at build.gradle:12",
        "uses package com.acme:rates [0.9] at build.gradle:13",
        "uses package com.acme:unknown at build.gradle:14",
        "uses package java [21] at old/build.gradle:1",
        "uses package com.acme.build [4.1 plugin] at client/build.gradle.kts:2",
        "uses package com.acme:fax [1.0] at client/build.gradle.kts:5",
        "uses package io.kotest:kotest-runner [6.0 test] at client/build.gradle.kts:6",
        "uses package com.acme:telex [3.0] at server/build.gradle.kts:2",
        "uses package com.acme:pager at third/build.gradle.kts:1",
      ]);
    });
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
        name: "left-pad",
        version: "1.0.0",
        dependencies: { x: "1" },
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
    expect(findings("requirements-dev.in", "acme-common>=1.2")).toEqual([
      "uses package acme-common [>=1.2]",
    ]);
    expect(
      findings("setup.py", `setup(name="limits", install_requires=["acme-common>=1.2"])`),
    ).toEqual(["provides package limits", "uses package acme-common [>=1.2]"]);
    expect(
      findings(
        "Pipfile",
        `[packages]\nacme-common = "==1.2"\nflask = {extras = ["async"], version = ">=3"}\n[dev-packages]\npytest = "*"\n[requires]\npython_version = "3.12"`,
      ),
    ).toEqual([
      "uses package acme-common [==1.2]",
      "uses package flask [>=3]",
      "uses package pytest [*]",
      "uses package python [3.12]",
    ]);
  });

  it("are read from lists of Python on one line, with quotes inside of them", () => {
    const needs = `["tomli>=1; python_version < '3.11'", 'acme-common', "six; os_name == \\"nt\\"", "flask>=3"]`;
    const used = [
      "uses package tomli [>=1]",
      "uses package acme-common",
      "uses package six",
      "uses package flask [>=3]",
    ];
    expect(findings("pyproject.toml", `[project]\ndependencies = ${needs}`)).toEqual(used);
    expect(findings("setup.py", `setup(install_requires=${needs})`)).toEqual(used);
    expect(
      findings("setup.py", `setup(install_requires=["requests[socks]>=2", "acme-common"])`),
    ).toEqual(["uses package requests [>=2]", "uses package acme-common"]);
  });

  it("are read from tables that TOML has for one package each", () => {
    expect(
      findings(
        "Cargo.toml",
        `[dependencies.serde]\nversion = "1.0"\nfeatures = ["derive"]\n[target.'cfg(unix)'.dependencies.libc]\nversion = "0.2"\n[dev-dependencies.limits]\npath = "../limits"\n[features]\nversion = "9"`,
      ),
    ).toEqual(["uses package serde [1.0]", "uses package libc [0.2]", "uses package limits"]);
    expect(
      findings(
        "pyproject.toml",
        `[tool.poetry.dependencies.acme-common]\nversion = "^1.2"\nextras = ["all"]`,
      ),
    ).toEqual(["uses package acme-common [^1.2]"]);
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
        "limits.gemspec",
        `Gem::Specification.new do |spec|\n  spec.name = "limits"\n  spec.add_dependency "acme-common", "~> 1.2"\nend`,
      ),
    ).toEqual(["provides package limits", "uses package acme-common [~>1.2]"]);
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
