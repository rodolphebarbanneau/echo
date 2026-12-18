// oxlint-disable effecttsgo/node-builtin-import -- Use the host's GitHub CLI session; never read or forward an account token.
import { execFile } from "node:child_process";
import * as Schema from "effect/Schema";
import { tmpdir } from "node:os";
import {
  parsePublicGitHubIssueUrl,
  IssueReviewProblem,
  type PublicGitHubRepository,
  type IssueReview,
} from "@echo/contracts";
import { canonicalJson, sha256Hex } from "../recordIdentity.ts";

export interface RemoteIssue {
  url: string;
  author: string;
  title: string;
  body: string;
}
export interface IssueSnapshot {
  account: string | null;
  destination: string | null;
  problem: IssueReview["problem"];
  issues: RemoteIssue[];
}
export interface GitHubIssues {
  inspect(repo: PublicGitHubRepository): Promise<IssueSnapshot>;
  post(
    repo: PublicGitHubRepository,
    expected: IssueSnapshot,
    text: { title: string; body: string },
    current: () => boolean,
  ): Promise<
    | { kind: "accepted"; reference: string }
    | { kind: "rejected"; reason: string }
    | { kind: "unknown" }
  >;
  read(
    repo: PublicGitHubRepository,
    url: string,
    expected?: IssueSnapshot,
  ): Promise<RemoteIssue | null>;
}

export function issueHash(title: string, body: string) {
  return sha256Hex(canonicalJson([title, body.replaceAll("\r\n", "\n")]));
}

type Problem = NonNullable<IssueReview["problem"]>;
class GitHubFailure extends Schema.TaggedError<GitHubFailure>()("GitHubFailure", {
  problem: IssueReviewProblem,
  rejected: Schema.Boolean,
}) {}
const isGitHubFailure = Schema.is(GitHubFailure);
function githubFailure(problem: Problem, rejected = false) {
  return new GitHubFailure({ problem, rejected });
}

function request(path: string, body?: { title: string; body: string }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const args = ["api", "--hostname", "github.com", "--method", body ? "POST" : "GET", path];
    if (body) args.push("--input", "-");
    const child = execFile(
      "gh",
      args,
      {
        cwd: tmpdir(),
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
          GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
          GH_PAGER: "cat",
          GH_DEBUG: "",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const status = Number(/\(HTTP (\d{3})\)/u.exec(stderr)?.[1]);
          const problem =
            status === 429 || /rate limit/iu.test(stderr)
              ? "rate_limit"
              : status === 403 || status === 401
                ? "permission"
                : status === 404
                  ? "unavailable"
                  : "connection";
          reject(githubFailure(problem, [400, 401, 403, 404, 410, 422, 429].includes(status)));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(githubFailure("unavailable"));
        }
      },
    );
    child.stdin?.on("error", () => {
      /* execFile reports the final outcome. */
    });
    child.stdin?.end(body ? JSON.stringify(body) : undefined);
  });
}
function record(value: unknown) {
  return (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
}
function issue(value: unknown, repo: PublicGitHubRepository): RemoteIssue | null {
  const data = record(value);
  const link = parsePublicGitHubIssueUrl(String(data.html_url), repo);
  const author = record(data.user).login;
  if (
    !link ||
    link.number !== data.number ||
    data.pull_request ||
    typeof data.title !== "string" ||
    typeof author !== "string"
  )
    return null;
  return {
    url: link.url,
    title: data.title,
    body: typeof data.body === "string" ? data.body : "",
    author,
  };
}
const pathFor = (repo: PublicGitHubRepository) => "repos/" + repo.owner + "/" + repo.repo;
async function identity(repo: PublicGitHubRepository) {
  const [user, metadata] = await Promise.all([request("user"), request(pathFor(repo))]);
  const account = record(user).login;
  const data = record(metadata);
  if (typeof account !== "string" || !account.trim()) throw githubFailure("connection");
  if (
    data.private !== false ||
    data.visibility !== "public" ||
    data.has_issues !== true ||
    data.archived !== false ||
    data.disabled !== false ||
    !Number.isSafeInteger(data.id) ||
    String(data.full_name).toLowerCase() !== (repo.owner + "/" + repo.repo).toLowerCase()
  )
    throw githubFailure("unavailable");
  return { account, destination: String(data.id) };
}

export const githubCliIssues: GitHubIssues = {
  async inspect(repo) {
    const issues: RemoteIssue[] = [];
    let account: string | null = null;
    let destination: string | null = null;
    try {
      ({ account, destination } = await identity(repo));
      let incomplete = false;
      for (const state of ["open", "closed"]) {
        const page = await request(
          pathFor(repo) + "/issues?state=" + state + "&per_page=100&sort=updated",
        );
        if (!Array.isArray(page)) throw githubFailure("unavailable");
        incomplete ||= page.length >= 100;
        for (const entry of page) {
          const remote = issue(entry, repo);
          if (remote) issues.push(remote);
          else if (!record(entry).pull_request) incomplete = true;
        }
      }
      return { issues, account, destination, problem: incomplete ? "incomplete" : null };
    } catch (error) {
      return {
        issues,
        account,
        destination,
        problem: isGitHubFailure(error) ? error.problem : "connection",
      };
    }
  },
  async post(repo, expected, text, current) {
    try {
      const live = await identity(repo);
      if (
        live.account !== expected.account ||
        live.destination !== expected.destination ||
        !current()
      )
        return { kind: "rejected", reason: "changed" };
    } catch (error) {
      return {
        kind: "rejected",
        reason: isGitHubFailure(error) ? error.problem : "connection",
      };
    }
    try {
      // Do not retry POST on a socket close, timeout or malformed response.
      const response = await request(pathFor(repo) + "/issues", {
        title: text.title,
        body: text.body,
      });
      const result = issue(response, repo);
      if (!result) return { kind: "unknown" };
      return { kind: "accepted", reference: result.url };
    } catch (error) {
      if (isGitHubFailure(error) && error.rejected)
        return { kind: "rejected", reason: error.problem };
      return { kind: "unknown" };
    }
  },
  async read(repo, url, expected) {
    const link = parsePublicGitHubIssueUrl(url, repo);
    if (!link) return null;
    const remote = issue(await request(pathFor(repo) + "/issues/" + link.number), repo);
    if (expected) {
      const live = await identity(repo);
      if (live.account !== expected.account || live.destination !== expected.destination)
        return null;
    }
    return remote?.url === link.url ? remote : null;
  },
};
