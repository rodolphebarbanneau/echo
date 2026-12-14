import { bundledStars, readStars } from "../lib/stars";
import { GitHubStarsLink } from "./GitHubStarsLink";

export async function GitHubStars() {
  const count = (await readStars()) ?? bundledStars;
  return <GitHubStarsLink initialCount={count} />;
}
