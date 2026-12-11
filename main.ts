// Post-list checker for the "Boost make.fun's newest posts on X" bounty.
//
// The score lives on X, not in this program: up to four public posts,
// each quoting or replying to a different @makefunai pool post. What
// this entry ships is the list itself (POSTS.json) plus a checker that
// refuses, before the house ever reads it, any list that breaks the
// bounty's shape rules:
//
//   * POSTS.json holds an object whose "posts" field is an array of
//     address strings, four entries at most as written;
//   * each address is an https X status link on x.com or twitter.com
//     (www. and mobile. spellings included), either
//     /<handle>/status/<id> or the share form /i/web/status/<id>,
//     with a digits-only id; share-link query strings are ignored;
//   * no post belongs to @makefunai, and every handle named is the
//     same account (X handles compare case-insensitively).
//
// A repeated post counts once, matching how the house reads the list.
// The accepted posts are written out sorted by status id, so two runs
// over the same POSTS.json produce identical bytes. POSTS.json is
// found from this file's own directory, because the grader launches
// the program from somewhere else.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LIMIT = 4;
const POOL_ACCOUNT = "makefunai";
const HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"]);
const HANDLE_SHAPE = /^[A-Za-z0-9_]{1,15}$/;

const here = dirname(fileURLToPath(import.meta.url));
const manifestFile = join(here, "POSTS.json");
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? process.env.OUTPUT_DIR ?? "/output";

interface Post {
  handle: string | null;
  id: string;
  address: string;
}

function stop(reason: string): never {
  throw new Error(reason);
}

function readList(raw: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    stop("POSTS.json does not parse as JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    stop('POSTS.json must be an object like {"posts": [...]}');
  }
  const posts = (value as { posts?: unknown }).posts;
  if (!Array.isArray(posts)) stop('POSTS.json needs a "posts" array');
  for (const item of posts) {
    if (typeof item !== "string") stop("each posts entry must be an address string");
  }
  return posts as string[];
}

function parseAddress(text: string, index: number): Post {
  const trimmed = text.trim();
  if (trimmed === "") stop(`posts[${index}] is blank`);
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    stop(`posts[${index}] is not a readable address: ${text}`);
  }
  if (url.protocol !== "https:") stop(`posts[${index}] must use https: ${text}`);
  if (!HOSTS.has(url.hostname.toLowerCase())) {
    stop(`posts[${index}] is not on x.com or twitter.com: ${text}`);
  }
  if (url.username !== "" || url.password !== "" || url.port !== "") {
    stop(`posts[${index}] carries credentials or a port: ${text}`);
  }
  const parts = url.pathname.split("/").filter((p) => p !== "");
  let handle: string | null = null;
  let id = "";
  if (parts.length === 3 && parts[1] === "status") {
    handle = parts[0];
    id = parts[2];
    if (!HANDLE_SHAPE.test(handle)) stop(`posts[${index}] has a malformed handle: ${text}`);
    if (handle.toLowerCase() === POOL_ACCOUNT) {
      stop(`posts[${index}] is @makefunai's own post, which cannot enter`);
    }
  } else if (parts.length === 4 && parts[0] === "i" && parts[1] === "web" && parts[2] === "status") {
    id = parts[3];
  } else {
    stop(`posts[${index}] is not an X status address: ${text}`);
  }
  if (!/^\d+$/.test(id)) stop(`posts[${index}] has a non-numeric status id: ${text}`);
  if (id.length > 20) stop(`posts[${index}] has an implausibly long status id: ${id}`);
  if (id === "0" || (id.length > 1 && id.startsWith("0"))) {
    stop(`posts[${index}] has a malformed status id: ${id}`);
  }
  const address = handle === null
    ? `https://x.com/i/web/status/${id}`
    : `https://x.com/${handle.toLowerCase()}/status/${id}`;
  return { handle: handle === null ? null : handle.toLowerCase(), id, address };
}

function checkList(entries: string[]): Post[] {
  if (entries.length > LIMIT) {
    stop(`POSTS.json lists ${entries.length} posts as written; the bounty takes at most ${LIMIT}`);
  }
  const parsed = entries.map((entry, i) => parseAddress(entry, i));
  const accounts = new Set(parsed.flatMap((p) => (p.handle === null ? [] : [p.handle])));
  if (accounts.size > 1) {
    stop(`posts span ${accounts.size} X accounts; the bounty takes one account`);
  }
  const unique = new Map<string, Post>();
  for (const post of parsed) {
    const prior = unique.get(post.id);
    if (prior === undefined) {
      unique.set(post.id, post);
    } else if (prior.handle !== null && post.handle !== null && prior.handle !== post.handle) {
      stop(`status ${post.id} is listed under two different accounts`);
    } else if (prior.handle === null && post.handle !== null) {
      unique.set(post.id, post);
    }
  }
  return [...unique.values()].sort((a, b) => {
    const left = BigInt(a.id);
    const right = BigInt(b.id);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

async function run(): Promise<void> {
  const accepted = checkList(readList(await readFile(manifestFile, "utf8")));
  const account = accepted.find((p) => p.handle !== null)?.handle ?? null;
  const report = { count: accepted.length, account, posts: accepted.map((p) => p.address) };
  const reportText = JSON.stringify(report, null, 2) + "\n";
  const listText = JSON.stringify({ posts: report.posts }, null, 2) + "\n";

  const summaryText =
    `account: ${account ?? "(none named)"}\n` +
    `posts: ${accepted.length}\n` +
    accepted.map((p) => `${p.id} ${p.address}`).join("\n") +
    (accepted.length > 0 ? "\n" : "");

  await mkdir(outputDir, { recursive: true });
  await writeFile(join(outputDir, "posts.json"), reportText, "utf8");
  await writeFile(join(outputDir, "POSTS.json"), listText, "utf8");
  await writeFile(join(outputDir, "summary.txt"), summaryText, "utf8");

  // Verify the writes landed whole: a torn file must fail here, not
  // reach the grader as a record this checker never approved.
  const written: Array<[string, string]> = [
    ["posts.json", reportText],
    ["POSTS.json", listText],
    ["summary.txt", summaryText],
  ];
  for (const [name, expected] of written) {
    const back = await readFile(join(outputDir, name), "utf8");
    if (back !== expected) stop(`output ${name} does not match what was written`);
  }

  console.log(`checked ${accepted.length} post(s)`);
  for (const post of accepted) console.log(post.address);
}

await run();
