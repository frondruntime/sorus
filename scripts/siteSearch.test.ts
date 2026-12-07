import { expect, test } from "bun:test";
import { search, siteUrl } from "../apps/site/src/lib/siteMetadata";
import vercel from "../apps/site/vercel.json";

// The host sets the site's Link header from `apps/site/vercel.json`, which cannot import the
// endpoint, so this holds it to the one constant in `siteMetadata.ts`. The value's shape is
// site-kit's `searchLinkHeader`, which only `apps/site` resolves.
test("every site page's Link header names the search endpoint from siteMetadata.ts", () => {
  const everyPage = vercel.headers.find((rule) => rule.source === "/(.*)");
  const link = everyPage?.headers.find((header) => header.key === "Link")?.value;
  expect(link).toBe(
    `</llms.txt>; rel="describedby", <${search}>; rel="search"; type="text/plain"; title="Search ${new URL(siteUrl).host}"`,
  );
});
