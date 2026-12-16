import { ScmError, type GitLabApi } from "./api";

export interface HeadPipeline {
  id: number;
  project_id?: number;
  status: string;
  sha: string;
  web_url?: string;
}

export interface PipelineSecurity {
  pipelineId: number;
  url: string;
  summary: string;
  guidance: string;
}

// GitLab recommends pipeline.securityReportFindings in place of the deprecated
// project vulnerability_findings REST endpoint. Never request traces or evidence.
const FINDINGS = `query PipelineFindings($project: ID!, $id: CiPipelineID!) {
  project(fullPath: $project) {
    pipeline(id: $id) {
      id sha status
      securityReportFindings(first: 20, severity: ["critical", "high"]) {
        nodes {
          severity state falsePositive solution
          identifiers { externalId }
          location {
            ... on VulnerabilityLocationDependencyScanning {
              file dependency { package { name } version }
            }
            ... on VulnerabilityLocationContainerScanning { dependency { package { name } version } }
            ... on VulnerabilityLocationSast { file startLine }
          }
        }
      }
    }
  }
}`;

interface Finding {
  severity: string;
  state?: string;
  falsePositive?: boolean;
  solution?: string | null;
  identifiers?: { externalId?: string }[];
  location?: {
    file?: string;
    startLine?: string;
    dependency?: { package?: { name?: string }; version?: string };
  };
}

interface FindingsResponse {
  data?: {
    project?: {
      pipeline?: {
        id: string;
        sha: string;
        status: string;
        securityReportFindings?: { nodes?: Finding[] };
      };
    };
  };
}

interface Job {
  name: string;
  status: string;
  failure_reason?: string;
  allow_failure?: boolean;
  pipeline?: { id: number; sha: string; project_id?: number };
  artifacts?: { file_type: string }[];
}

function suggestedVersions(solution?: string | null): string | undefined {
  const hint = solution
    ?.trim()
    .slice(0, 256)
    .match(
      /^(?:(?:upgrade|update|bump)\b.{0,90}?\bto|(?:fixed|patched) in)\s+(?:versions?\s+)?(.+)/i,
    )?.[1];
  if (!hint) return undefined;
  const versions = [];
  for (const item of hint.split(/,\s*/)) {
    const version = item.match(/^v?\d+(?:\.\d+)+(?:[-+][\w.-]*\w)?(?=\.?(?:\s|$))/)?.[0];
    if (!version) break;
    versions.push(version);
  }
  return versions.join(", ");
}

// Only structured identifiers and version hints reach the task. Scanner
// descriptions and suggested commands are untrusted and can contain secrets.
function findingDetails(finding: Finding): string {
  const id = finding.identifiers?.find(({ externalId }) =>
    /^(?:CVE-\d{4}-\d{4,10}|GHSA-[\da-z]{4}-[\da-z]{4}-[\da-z]{4})$/i.test(externalId ?? ""),
  )?.externalId;
  const location = finding.location;
  const dependency = location?.dependency;
  const name = dependency?.package?.name;
  const version = dependency?.version;
  const details = [finding.severity === "CRITICAL" ? "Critical finding" : "High severity finding"];
  if (id) details.push(id);
  if (name && /^[@\w./+-]{1,100}$/.test(name)) {
    details.push(name, ...(version && /^[\w.+-]{1,40}$/.test(version) ? [version] : []));
  }
  if (location?.file && /^[\w./@+-]{1,160}$/.test(location.file)) {
    const line = location.startLine;
    details.push("in", line && /^\d+$/.test(line) ? `${location.file}:${line}` : location.file);
  }
  const solution = suggestedVersions(finding.solution);
  if (solution) details.push(`(scanner suggested ${solution})`);
  return details.join(" ");
}

const scannerNames = [
  /\b(sca|sea|sast|dast|snyk|trivy|veracode|checkmarx)\b/,
  /\b(dependency|container|security) scan(ning)?\b/,
  /\b(secret detection|security policy|security gate)\b/,
  /\b(high|critical) (severity )?vuln(erability|erabilities)?\b/,
];

function securityJob(job: Job, pipeline: HeadPipeline): boolean {
  if (job.status !== "failed" || job.allow_failure) return false;
  if (job.failure_reason && job.failure_reason !== "script_failure") return false;
  if (job.pipeline) {
    if (job.pipeline.id !== pipeline.id || job.pipeline.sha !== pipeline.sha) return false;
    if (
      pipeline.project_id &&
      job.pipeline.project_id &&
      job.pipeline.project_id !== pipeline.project_id
    )
      return false;
  }
  const name = job.name.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return (
    scannerNames.some((pattern) => pattern.test(name)) ||
    Boolean(
      job.artifacts?.some(({ file_type }) =>
        /^(sast|dast|dependency_scanning|container_scanning|secret_detection)$/.test(file_type),
      ),
    )
  );
}

// Security reports require Ultimate and separate access. Missing capabilities
// must leave other suggestions usable. Honor rate limits across all requests.
function unavailable(error: unknown): undefined {
  if (!(error instanceof ScmError) || error.status === 429) throw error;
  return undefined;
}

export async function checkPipeline(
  gitlab: GitLabApi,
  project: string,
  pipeline: HeadPipeline,
): Promise<PipelineSecurity | undefined> {
  if (!Number.isSafeInteger(pipeline.id) || pipeline.id < 1) return;
  const url = `${gitlab.instance}/${project}/-/pipelines/${pipeline.id}`;
  if (pipeline.web_url && pipeline.web_url !== url) return;
  const id = `gid://gitlab/Ci::Pipeline/${pipeline.id}`;
  const report = await gitlab
    .request<FindingsResponse>("could not read pipeline findings", "POST", "/graphql", {
      query: FINDINGS,
      variables: { project, id },
    })
    .catch(unavailable);
  const current = report?.data?.project?.pipeline;
  if (current && (current.id !== id || current.sha !== pipeline.sha || current.status !== "FAILED"))
    return;
  const findings =
    current?.securityReportFindings?.nodes?.filter(
      (item) =>
        item &&
        ["HIGH", "CRITICAL"].includes(item.severity) &&
        !item.falsePositive &&
        (!item.state || ["DETECTED", "CONFIRMED"].includes(item.state)),
    ) ?? [];
  if (findings.length) {
    const details = findings
      .sort((a, b) => a.severity.localeCompare(b.severity))
      .slice(0, 5)
      .map(findingDetails);
    return {
      pipelineId: pipeline.id,
      url,
      summary: details[0]!.slice(0, 240),
      guidance: details.join("\n"),
    };
  }

  const jobs = await gitlab
    .request<Job[]>(
      "could not read failed pipeline jobs",
      "GET",
      `/projects/${encodeURIComponent(project)}/pipelines/${pipeline.id}/jobs?scope=failed&per_page=100`,
    )
    .catch(unavailable);
  if (!Array.isArray(jobs)) return;
  const job = jobs.find((entry) => securityJob(entry, pipeline));
  if (!job) return;
  const label = /^[\w./:-]{1,80}$/.test(job.name) ? ` “${job.name}”` : "";
  const summary = `Security check${label} failed`;
  return {
    pipelineId: pipeline.id,
    url,
    summary,
    guidance: `${summary}. No specific finding was available. Verify the cause before changing code.`,
  };
}
