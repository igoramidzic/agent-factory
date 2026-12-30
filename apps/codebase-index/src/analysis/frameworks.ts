/** Names of what a repository is built with, told from the packages that it uses. */

import { type IndexedLink } from "@af/codebase-index";

/** By the start of a package's key. The first that fits names it. */
const FRAMEWORKS: [RegExp, string][] = [
  [/^maven:org\.springframework\.boot[:.]/, "Spring Boot"],
  [/^maven:org\.springframework\.cloud:/, "Spring Cloud"],
  [/^maven:org\.springframework\.batch:|:spring-boot-starter-batch$/, "Spring Batch"],
  [/^maven:org\.springframework\.kafka:/, "Spring Kafka"],
  [/^maven:org\.springframework:/, "Spring"],
  [/^maven:io\.quarkus[:.]/, "Quarkus"],
  [/^maven:io\.micronaut[:.]/, "Micronaut"],
  [/^maven:io\.ktor[:.]/, "Ktor"],
  [/^maven:io\.dropwizard:/, "Dropwizard"],
  [/^maven:org\.apache\.camel[:.]/, "Apache Camel"],
  [/^maven:org\.apache\.spark:|^pypi:pyspark$/, "Spark"],
  [/^maven:org\.apache\.flink:/, "Flink"],
  [/^maven:org\.apache\.beam:|^pypi:apache-beam$/, "Beam"],
  [/^maven:com\.typesafe\.play:|^maven:org\.playframework:/, "Play"],
  [/^maven:org\.hibernate[:.]/, "Hibernate"],
  [/^npm:next$/, "Next.js"],
  [/^npm:@angular\/core$/, "Angular"],
  [/^npm:react-native$/, "React Native"],
  [/^npm:react$/, "React"],
  [/^npm:vue$/, "Vue"],
  [/^npm:svelte$/, "Svelte"],
  [/^npm:@nestjs\/core$/, "NestJS"],
  [/^npm:express$/, "Express"],
  [/^npm:fastify$/, "Fastify"],
  [/^npm:electron$/, "Electron"],
  [/^pypi:django$/, "Django"],
  [/^pypi:flask$/, "Flask"],
  [/^pypi:fastapi$/, "FastAPI"],
  [/^pypi:apache-airflow$/, "Airflow"],
  [/^gem:rails$/, "Rails"],
  [/^gem:sinatra$/, "Sinatra"],
  [/^composer:laravel\/framework$/, "Laravel"],
  [/^nuget:microsoft\.aspnetcore\./, "ASP.NET Core"],
  [/^nuget:microsoft\.aspnet\./, "ASP.NET"],
  [/^nuget:microsoft\.(?:azure\.webjobs|azure\.functions|net\.sdk\.functions)/, "Azure Functions"],
  [/^nuget:microsoft\.entityframework/, "Entity Framework"],
  [/^go:github\.com\/gin-gonic\/gin$/, "Gin"],
  [/^go:github\.com\/labstack\/echo/, "Echo"],
  [/^cargo:actix-web$/, "Actix"],
  [/^cargo:axum$/, "Axum"],
];
const VERSIONED =
  /^(?:maven:org\.springframework\.boot:spring-boot-starter-parent|npm:(?:react|next|vue|@angular\/core)|pypi:django|gem:rails)$/;

export function frameworksOf(links: IndexedLink[]) {
  const found = new Map<string, string>();
  for (const { kind, key, role, detail } of links) {
    if (kind !== "package" || role !== "uses") continue;
    const name = FRAMEWORKS.find(([start]) => start.test(key))?.[1];
    if (!name) continue;
    const version = VERSIONED.test(key) ? (/\d+(?:\.\d+)*/.exec(detail)?.[0] ?? "") : "";
    if (!found.get(name)) found.set(name, version);
  }
  // Spring Boot says all that Spring does.
  if (found.has("Spring Boot")) found.delete("Spring");
  return [...found].map(([name, version]) => (version ? name + " " + version : name)).slice(0, 10);
}
