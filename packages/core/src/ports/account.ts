/**
 * Account port: a person's own account at a source-control provider. It answers
 * two questions the SCM port cannot, because that one acts as the factory:
 * who is this person, and which repositories have they given the factory?
 *
 * GitHub is the first adapter (a GitHub App: device-code sign-in, and the
 * repositories of the installations the person can reach). GitLab offers the same
 * through its device authorization grant and project membership.
 */

/** What a person types into the provider's page to approve a sign-in from a terminal. */
export interface DeviceLogin {
  /** Secret handle the client polls with. */
  deviceCode: string;
  /** Short code the person enters at `verificationUri`. */
  userCode: string;
  verificationUri: string;
  /** Seconds until the codes stop working. */
  expiresIn: number;
  /** Seconds the client must wait between polls. */
  interval: number;
}

/** The person's credential at the provider. Stored encrypted; never sent to a client. */
export interface AccountTokens {
  accessToken: string;
  refreshToken?: string;
  /** ISO 8601. Absent: the token does not expire. */
  expiresAt?: string;
}

export type DevicePoll =
  | { status: "pending" }
  /** Still pending, and the client must poll more slowly from now on. */
  | { status: "slow_down"; interval: number }
  | { status: "denied" }
  | { status: "expired" }
  | { status: "granted"; tokens: AccountTokens };

export interface AccountProfile {
  /** The provider's immutable id for the account. Logins can be renamed; this cannot. */
  subject: string;
  login: string;
  name: string;
  /** A verified address, or null when the provider did not share one. */
  email: string | null;
}

/** A repository the person can push to and has given the factory access to. */
export interface AccountRepo {
  slug: string;
  description: string;
  defaultBranch: string;
}

/** Thrown when the stored credential no longer works: the person has to sign in again. */
export class AccountAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountAuthError";
  }
}

export interface AccountProvider {
  /** Matches the SCM provider id of the repos it lists, e.g. `github`. */
  readonly id: string;
  /** Where the person chooses which repositories the factory may use. */
  readonly installUrl: string;
  startDeviceLogin(): Promise<DeviceLogin>;
  pollDeviceLogin(deviceCode: string): Promise<DevicePoll>;
  /** Throws AccountAuthError when the refresh token is no longer accepted. */
  refresh(tokens: AccountTokens): Promise<AccountTokens>;
  getProfile(accessToken: string): Promise<AccountProfile>;
  /** Throws AccountAuthError when the token is rejected. */
  listRepos(accessToken: string): Promise<AccountRepo[]>;
}
