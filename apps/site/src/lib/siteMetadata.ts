import type { SiteIdentity } from "@frondruntime/site-kit/types";

export const siteName = "Sorus";
export const siteUrl = "https://sorus.frondruntime.dev";
export const siteDescription =
  "Sorus — reactive state that’s hard to get wrong. Synchronous state for domain models, built so the usual state bugs cannot happen and the rest fail where you, or your agent, can see them.";
export const projectRepositoryUrl = "https://github.com/frondruntime/sorus";
/**
 * The site's search endpoint for agents (Context7 Ask), with its site key. The head tag, the
 * hidden note, the agent files' Search section, and the `Link` header in `vercel.json` all come
 * from it (`@frondruntime/site-kit/agent-search`).
 */
export const search = "https://context7.com/api/v2/ask?siteKey=ask_185945cf60d90251a240073c";

/** What every page's head says about the site (`BaseLayout` in `@frondruntime/site-kit`). */
export const site: SiteIdentity = {
  name: siteName,
  url: siteUrl,
  description: siteDescription,
  ogImageAlt: "Sorus — reactive state that’s hard to get wrong",
  repositoryUrl: projectRepositoryUrl,
  licenseUrl: "https://opensource.org/licenses/MIT",
  author: {
    name: "Roman Dubinin",
    url: "https://romanonthego.dev",
    id: "https://romanonthego.dev/#person",
    twitterHandle: "@romanonthego",
    sameAs: [
      "https://github.com/romanonthego",
      "https://x.com/romanonthego",
      "https://www.linkedin.com/in/romanonthego/",
    ],
  },
  // The publisher both Sorus's and Frond's sites name. The `@id` and its facts match Frond's site,
  // so the two graphs describe one organization.
  organization: {
    id: "https://frondruntime.dev/#organization",
    name: "Frond",
    url: "https://frondruntime.dev",
    profile: "https://github.com/frondruntime",
  },
  search,
};

/** What `/llms.txt`, `/llms-full.txt`, and each page's Markdown copy say about the site. */
export const llmsIntro =
  "Sorus is observable state for TypeScript and React. `@frondruntime/sorus` and `@frondruntime/sorus-react` import nothing from Effect; Effect Schema support is the separate, opt-in package `@frondruntime/sorus-effect`. Each link points to the Markdown source of a documentation page; the HTML page is at the same URL without `.md` (without `/index.md` for a section page).";
export const llmsFullIntro =
  "This file is generated mechanically from the Markdown source for the Sorus documentation.";
