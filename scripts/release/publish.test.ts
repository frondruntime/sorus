import { expect, test } from "bun:test";
import { Effect } from "effect";
import { type ReleasePackage, releasePackages } from "./packages.ts";
import { checkManifests, distTagOf, type PackageManifest } from "./publish.ts";

test("a prerelease is published under next, a release under latest", () => {
  expect(distTagOf("0.2.0-rc.1")).toBe("next");
  expect(distTagOf("0.2.0")).toBe("latest");
  expect(distTagOf("0.2.0+build-1")).toBe("latest");
  expect(distTagOf("0.2.0-rc.1+build-1")).toBe("next");
});

const line = (version: string, formVersion: string, coreRange = `^${version}`) =>
  releasePackages
    .filter((released) => released.publishes)
    .map((released): readonly [ReleasePackage, PackageManifest] => {
      const own = released.line === "sorus" ? version : formVersion;
      const peers: Record<string, string> =
        released.key === "sorus-form-react"
          ? { "@frondruntime/sorus": coreRange, "@frondruntime/sorus-form": formVersion }
          : released.key === "sorus-form" || released.key === "sorus-machine"
            ? { "@frondruntime/sorus": coreRange }
            : released.key === "sorus-core"
              ? {}
              : { "@frondruntime/sorus": version };
      return [released, { name: released.name, version: own, peerDependencies: peers }];
    });

test("each version line shares one version, and names another line by a caret range", () => {
  const versions = Effect.runSync(checkManifests(line("0.3.1", "0.1.0-alpha.0")));
  expect(versions.get("sorus")).toBe("0.3.1");
  expect(versions.get("sorus-form")).toBe("0.1.0-alpha.0");
  expect(versions.get("sorus-machine")).toBe("0.1.0-alpha.0");
  expect(distTagOf(versions.get("sorus-form") ?? "")).toBe("next");
});

test("a form package naming the core at an exact version or a stale range fails", () => {
  for (const range of ["0.3.1", "^0.3.0", "workspace:*"]) {
    const exit = Effect.runSyncExit(checkManifests(line("0.3.1", "0.1.0-alpha.0", range)));
    expect(exit._tag).toBe("Failure");
  }
});
