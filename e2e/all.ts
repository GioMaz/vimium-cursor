/** Runs run.ts in parallel shards, each with its own Chrome, profile and server. */
import { availableParallelism } from "node:os";
import { join } from "node:path";

// Leave cores free: the smooth scrolling tests depend on steady frames.
const shards = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 3)));
const codes = await Promise.all(
  Array.from({ length: shards }, (_, i) => {
    const env = { ...process.env, SHARD: `${i}/${shards}` };
    return Bun.spawn(["bun", join(import.meta.dir, "run.ts")], { env, stdout: "inherit", stderr: "inherit" }).exited;
  }),
);
process.exit(codes.some((c) => c !== 0) ? 1 : 0);
