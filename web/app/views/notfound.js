// views/notfound.js — the view at an address no route claims (routes.js "notfound"). On the static site
// GitHub Pages answers such an address with 404.html, which runs the app: a mistyped or retired address still
// offers a search over the ranked projects and the way back to the rankings. A saved comparison
// (`/compare/?cmp=owner/name,owner/name`, a view the site no longer has) also gets a link to each project it named.

import * as copy from "../copy.js";
import { projectPath, routePath } from "../routes.js";
import { comparedProjects } from "../state.js";
import { escapeHtml } from "../escape.js";

/** The search is a plain form to the leaderboard's address (`?q=`), so it works before the app has started. */
export function renderShell(state) {
  const home = escapeHtml(routePath("ranked"));
  const compared = comparedProjects(state.missingPath)
    .map(({ owner, name }) => `<li><a href="${escapeHtml(projectPath(owner, name))}">${escapeHtml(`${owner}/${name}`)}</a></li>`)
    .join("");
  const heading = compared ? copy.COMPARED_HEADING : copy.NOT_FOUND_HEADING;
  return (
    `<section class="not-found" aria-labelledby="not-found-heading">` +
    `<h1 id="not-found-heading" class="view-heading">${escapeHtml(heading)}</h1>` +
    (compared
      ? `<p>${escapeHtml(copy.COMPARED_TEXT)}</p><ul class="not-found-projects">${compared}</ul>`
      : `<p>${escapeHtml(copy.notFoundText(state.missingPath || "/"))}</p>`) +
    `<form class="not-found-search" action="${home}" method="get" role="search">` +
    `<label class="field-label" for="not-found-q">${escapeHtml(copy.NOT_FOUND_SEARCH_LABEL)}</label>` +
    `<input class="control" id="not-found-q" type="search" name="q" autocomplete="off">` +
    `<button type="submit" class="icon-button">${escapeHtml(copy.NOT_FOUND_SEARCH_BUTTON)}</button>` +
    `</form>` +
    `<p><a href="${home}" data-route-tab="ranked">${escapeHtml(copy.NOT_FOUND_HOME_LINK)}</a></p>` +
    `</section>`
  );
}
