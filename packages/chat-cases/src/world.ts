/** What a test chat finds when it begins: made-up people, repositories, merge requests and issues. */

/** Who is signed in. Everything is done as them. */
export const PERSON = { name: "Robin Lake", email: "robin@example.com", username: "robin" };

export type Files = Record<string, string>;
/** Null removes a file. */
export type FileChanges = Record<string, string | null>;

export interface RepositorySeed {
  /** On the simulated GitLab, such as `acme/orders-api`. */
  path: string;
  description: string;
  files: Files;
  /**
   * What the person may do there. `none`: only the codebase index can read it. `read`: they cannot
   * push. Absent: they are a developer of it.
   */
  access?: "none" | "read";
}

export interface PipelineSeed {
  status: "success" | "failed" | "running";
  jobs: { name: string; stage: string; status: "success" | "failed" | "running"; log?: string }[];
}

export interface MergeRequestSeed {
  repository: string;
  number: number;
  title: string;
  description: string;
  author: string;
  /** Its branch, with one commit on top of `main`. */
  source: string;
  changes: FileChanges;
  state?: "opened" | "merged" | "closed";
  draft?: true;
  reviewers?: string[];
  approvedBy?: string[];
  /** Who said what. With a `path` it is a thread on a line, which can be resolved. */
  discussions?: {
    path?: string;
    line?: number;
    resolved?: true;
    notes: [author: string, body: string][];
  }[];
  pipeline?: PipelineSeed;
}

export interface World {
  /** Absent: the person has not connected GitLab. */
  gitlab?: true;
  /** Absent: they have not connected Jira. With it, the sample board of the app is there. */
  jira?: {
    /** What the person wrote on issues of it. */
    comments?: [key: string, text: string][];
  };
  /** The codebase index has read all repositories, the hidden ones too. */
  index?: true;
  /** The repository that the chat works in, and its branch if that is not the default one. */
  works?: { in: string; on?: string };
  /** They have a project with this repository, whose open merge requests the app looks at. */
  project?: { with: string };
  /** What the agent remembers about the person. */
  memories?: string[];
  skills?: { name: string; description: string; instructions: string }[];
}

/** One message of the person, or a button that they press. */
export type Step =
  | {
      say: string;
      /** They switched plan mode on. */
      plan?: true;
      files?: { name: string; text: string }[];
    }
  /** They approve the plan that was just presented. */
  | { approve: "plan" }
  /** They take the suggestion that the app has for this merge request. It begins the chat. */
  | { take: "suggestion"; for: number };
