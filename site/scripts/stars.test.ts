import assert from "node:assert/strict";
import { test } from "node:test";
import { createStarReader, repositoryApi } from "../lib/stars.ts";

test("GitHub stars share one bounded, anonymous request and include zero", async () => {
  let time = 0;
  let requests = 0;
  const read = createStarReader(
    async (url, init) => {
      requests++;
      assert.equal(url, "https://api.github.com/repos/rodolphebarbanneau/echo");
      assert.equal(url, repositoryApi);
      assert.ok(init?.signal);
      assert.equal(init?.credentials, "omit");
      assert.equal(init?.referrerPolicy, "no-referrer");
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return Response.json({ stargazers_count: requests === 1 ? 1234 : 0 });
    },
    () => time,
  );

  assert.deepEqual(await Promise.all([read(), read()]), [1234, 1234]);
  assert.equal(await read(), 1234);
  assert.equal(requests, 1);
  time += 5 * 60_000;
  assert.equal(await read(), 0);
  assert.equal(requests, 2);
});

test("throttling, offline and malformed replies retain the last successful count", async () => {
  let time = 0;
  const replies = [
    new Response(null, { status: 403 }),
    Response.json({ stargazers_count: 7 }),
    new Response(null, { status: 429 }),
    new Response("invalid JSON"),
    ...[null, {}, "9", -1, 0.1, Number.MAX_SAFE_INTEGER + 1].map((stargazers_count) =>
      Response.json({ stargazers_count }),
    ),
  ];
  const read = createStarReader(
    async () => {
      const next = replies.shift();
      if (!next) throw new TypeError("Offline");
      return next;
    },
    () => time,
  );
  assert.equal(await read(), null);
  const remaining = replies.length;
  for (let i = 0; i <= remaining; i++) {
    time += 5 * 60_000;
    assert.equal(await read(), 7);
  }
});
