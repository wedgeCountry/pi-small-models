import { test } from "node:test";
import assert from "node:assert/strict";
import { clearProfiles, registerProfile, routeFile } from "../../src/cace/core/router/router.ts";
import type { Profile } from "../../src/cace/core/router/profile.ts";

const pythonProfile: Profile = { name: "python", extensions: [".py", ".pyi"] };

test("routeFile resolves by lower-cased extension and returns undefined for unknown extensions", () => {
  clearProfiles();
  registerProfile(pythonProfile);
  assert.equal(routeFile("pkg/mod.py")?.name, "python");
  assert.equal(routeFile("pkg/UPPER.PY")?.name, "python");
  assert.equal(routeFile("pkg/stub.pyi")?.name, "python");
  assert.equal(routeFile("pkg/mod.ts"), undefined);
  assert.equal(routeFile("README"), undefined);
  clearProfiles();
});

test("the first registered profile wins for an extension and onMutation is carried", () => {
  clearProfiles();
  const calls: string[] = [];
  const first: Profile = { name: "first", extensions: [".py"], onMutation: (f) => calls.push(f) };
  registerProfile(first);
  registerProfile({ name: "second", extensions: [".py"] });
  const routed = routeFile("a.py");
  assert.equal(routed?.name, "first");
  routed?.onMutation?.("a.py");
  assert.deepEqual(calls, ["a.py"]);
  clearProfiles();
});
