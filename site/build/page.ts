// The pages of the wiki. The browser gets them finished, so they can be read without scripts.

import type { Article, Articles } from "./articles.ts";
import { type Icon, icon } from "./icons.ts";
import { type Heading, inline, quote, toHtml } from "./markdown.ts";
import { type Group, MENU, ORDER, groupOf } from "./menu.ts";

const SITE = "https://varsel.t7sen.com";
const REPO = "https://github.com/T7SEN/varsel";
const ABOUT = "How every part of Varsel works, on your PC and on your phone.";

interface Page {
  path: string;
  title: string;
  /** For search engines and link previews. */
  about: string;
  main: string;
  headings?: Heading[];
}

const LOGO = `<a class="br" href="/#top"><svg width="27" height="27" viewBox="0 0 256 256" aria-hidden="true">
<g fill="#f4f7fa"><path d="M7.9 246 51.8 124 95.8 246Z" /><path d="M135.8 246 191.9 90 248.1 246Z" /></g>
<path fill="#5fe3d4" d="M115.8 6 138.8 144.1 115.8 208 92.8 144.1Z" /></svg>Varsel</a>`;

const here = (on: boolean) => (on ? ' aria-current="page"' : "");

function menu(articles: Articles, path: string): string {
  const item = (slug: string) =>
    `<li><a href="/wiki/${slug}"${here(path === `/wiki/${slug}`)}>${articles.get(slug)!.title}</a></li>`;
  const group = ({ page, icon: sign, articles: inside }: Group) => {
    const { title } = articles.get(page)!;
    const open = [page, ...inside].some((slug) => path === `/wiki/${slug}`);
    return `<div class="grp"${open ? " data-open" : ""}>
<div class="name"><a href="/wiki/${page}"${here(path === `/wiki/${page}`)}>${icon(sign)}<span>${title}</span></a><button type="button" aria-label="${title} pages" aria-expanded="${open}">${icon("next", 16)}</button></div>
<div class="inside"><ul>${inside.map(item).join("")}</ul></div>
</div>`;
  };
  const top = (to: string, sign: Icon, name: string) =>
    `<a class="one" href="${to}"${here(path === to)}>${icon(sign)}<span>${name}</span></a>`;
  return `<aside class="side" id="side" aria-label="Wiki">
<nav aria-label="Wiki pages">${top("/wiki", "home", "Start page")}${MENU.map(group).join("")}</nav>
<div class="low">${top("/help", "help", "Quick help")}${top("/privacy", "shield", "Privacy")}${top(REPO, "github", "GitHub")}</div>
</aside>`;
}

const list = (headings: Heading[]) =>
  `<ul>${headings
    .map(({ id, text, level }) => {
      // A link can't be inside another one.
      const plain = text.replace(/<\/?a\b[^>]*>/g, "");
      return `<li${level > 2 ? ' class="sub"' : ""}><a href="#${id}">${plain}</a></li>`;
    })
    .join("")}</ul>`;

const beside = (headings: Heading[]) => `<nav class="toc" aria-label="On this page">
<b>On this page</b>${list(headings)}
<div class="tools"><button type="button" data-link>${icon("copy", 18)}<span>Copy link</span></button><a href="${REPO}/issues/new/choose">${icon("chat", 18)}<span>Tell me what's missing</span></a></div>
</nav>`;

function whole(articles: Articles, { path, title, about, main, headings = [] }: Page): string {
  const start = path === "/wiki";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="theme-color" content="#050b14" />
<meta name="color-scheme" content="dark" />
<title>${title}</title>
<meta name="description" content="${quote(about)}" />
<link rel="canonical" href="${SITE}${path}" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Varsel" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${quote(about)}" />
<meta property="og:url" content="${SITE}${path}" />
<meta property="og:image" content="${SITE}/share.jpg" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="preload" href="/node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="/src/page.css" />
<link rel="stylesheet" href="/src/wiki.css" />
<script type="module" src="/src/wiki.ts"></script>
</head>
<body class="wiki${start ? " start" : ""}">
<a class="skip" href="#text">Skip to the text</a>
<div class="scene" aria-hidden="true"></div>
<header class="top">
<button class="ham" type="button" aria-expanded="false" aria-controls="side" aria-label="Menu">${icon("menu", 22)}</button>
${LOGO}<span class="tag">Wiki</span>
<nav aria-label="Main"><a href="/#top">Website</a><a href="/help">Quick help</a><a href="${REPO}/releases/latest">Download</a></nav>
<button class="seek" type="button">${icon("search", 18)}<span>Search the wiki</span><kbd aria-hidden="true">Ctrl K</kbd></button>
<a class="gh" href="${REPO}" aria-label="Varsel on GitHub">${icon("github", 21)}</a>
</header>
<div class="shade" hidden></div>
${menu(articles, path)}
<main class="page body" id="text">${main}</main>
${headings.length ? beside(headings) : ""}
<footer class="end"><p>Varsel isn't endorsed by Riot Games and doesn't reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc.</p></footer>
<dialog class="spot" aria-label="Search the wiki" data-lenis-prevent><div>
<label>${icon("search", 21)}<input type="search" placeholder="What are you looking for?" aria-label="Search" role="searchbox" aria-controls="results" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></label>
<div class="results" id="results"></div>
<p class="keys"><span><kbd>&uarr;</kbd><kbd>&darr;</kbd> Move</span><span><kbd>Enter</kbd> Open</span><span><kbd>Esc</kbd> Close</span></p>
</div></dialog>
<dialog class="picture" aria-label="Picture" data-lenis-prevent><img alt=""><button type="button" aria-label="Close">${icon("close", 22)}</button></dialog>
<p class="heard" role="status"></p>
</body>
</html>
`;
}

function startPage(articles: Articles): string {
  const first = (to: string, small: string, name: string, more: string, kind = "") =>
    `<a class="first${kind}" href="${to}"><span><small>${small}</small><b>${name}</b><em>${more}</em></span>${icon("go", 22)}</a>`;
  const group = ({ page, icon: sign, about, articles: inside }: Group) => `<section class="group">
<h2><a href="/wiki/${page}"><i>${icon(sign, 22)}</i>${articles.get(page)!.title}</a></h2>
<p>${about}</p>
<ul>${inside.map((slug) => `<li><a href="/wiki/${slug}">${articles.get(slug)!.title}${icon("go", 16)}</a></li>`).join("")}</ul>
</section>`;
  return whole(articles, {
    path: "/wiki",
    title: "Varsel wiki",
    about: ABOUT,
    main: `<div class="hello"><h1>Varsel wiki</h1><p class="lead">${ABOUT}</p>
<button class="seek wide" type="button">${icon("search", 21)}<span>Search the wiki</span><kbd aria-hidden="true">Ctrl K</kbd></button></div>
<div class="firsts">
${first("/wiki/install", "New here?", "Install Varsel", "Then pair your phone")}
${first("/wiki/first-match", "Already paired?", "Your first match", "From the lobby to the game")}
${first("/help/alerts", "No sound?", "Fix your alerts", "Choose what happened", " warm")}
</div>
<div class="groups">${MENU.map(group).join("\n")}</div>`,
  });
}

function articlePage(articles: Articles, article: Article): string {
  const { slug, title, lead, related, body } = article;
  const get = (slug: string): Article => {
    const found = articles.get(slug);
    if (!found)
      throw new Error(`${article.slug}.md leads to "${slug}", and there's no such article`);
    return found;
  };
  const link = (slug: string) => `/wiki/${get(slug).slug}`;
  const group = groupOf(slug);
  const cards = group.articles
    .map(get)
    .map(
      (it) =>
        `<a href="/wiki/${it.slug}"><b>${it.title}</b><span>${it.about}</span>${icon("go", 18)}</a>`,
    );
  const { html, headings } = toHtml(body, {
    link,
    cards: `<div class="cards">${cards.join("")}</div>`,
  });

  const more = related
    .map(get)
    .map((it) => `<li><a href="/wiki/${it.slug}">${it.title}</a><span>${it.about}</span></li>`);
  const also = more.length
    ? `<h2 id="related-pages"><a href="#related-pages">Related pages</a></h2><ul class="rel">${more.join("")}</ul>`
    : "";

  const at = ORDER.indexOf(slug);
  const [before, after] = [ORDER[at - 1], ORDER[at + 1]].map((it) => (it ? get(it) : undefined));
  const text = (small: string, it: Article) =>
    `<span><small>${small}</small><b>${it.title}</b><em>${it.about}</em></span>`;
  const turn = [
    before
      ? `<a href="/wiki/${before.slug}">${icon("back", 18)}${text("Previous", before)}</a>`
      : "<span></span>",
    after
      ? `<a class="r" href="/wiki/${after.slug}">${text("Next", after)}${icon("go", 18)}</a>`
      : "",
  ];

  const inGroup =
    group.page === slug
      ? ""
      : `<a href="/wiki/${group.page}">${get(group.page).title}</a>${icon("next", 14)}`;
  const contents =
    headings.length > 1
      ? `<details class="contents"><summary>${icon("list", 18)}On this page${icon("down", 18)}</summary>${list(headings)}</details>`
      : "";
  return whole(articles, {
    path: `/wiki/${slug}`,
    title: `${title} | Varsel wiki`,
    about: lead,
    headings,
    main: `<article>
<nav class="crumb" aria-label="Where you are"><a href="/wiki">Wiki</a>${icon("next", 14)}${inGroup}<span aria-current="page">${title}</span></nav>
<h1>${title}</h1><p class="lead">${inline(lead, link)}</p>${contents}
<div class="txt">${html}${also}</div>
</article>
<nav class="pn" aria-label="More articles">${turn.join("")}</nav>
<p class="said">Something wrong or missing here? <a href="${REPO}/issues/new/choose">Tell me on GitHub</a>.</p>`,
  });
}

/** Every page of the wiki, by its address. */
export function wikiPages(articles: Articles): Map<string, string> {
  return new Map([
    ["/wiki", startPage(articles)],
    ...[...articles.values()].map(
      (it) => [`/wiki/${it.slug}`, articlePage(articles, it)] as [string, string],
    ),
  ]);
}
