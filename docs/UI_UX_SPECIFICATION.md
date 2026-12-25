# How Porchlamp's pages look and read

Porchlamp answers one question: **will this project answer my pull request?** Someone about to spend an evening on a
fix opens a page to find out.

These are the rules for every page of porchlamp.org. A change to `web/` or to the pages `porchlamp/serve/` writes keeps
them. Most of them come from something a reader ran into; where a test holds a rule, it is named.
[`v2/06-UX-DESIGN.md`](v2/06-UX-DESIGN.md) says what each view holds. Where the two disagree, this file wins.

## The answer first

- **A page opens with its answer**, in its largest text, on a phone's first screen: the number and what it counts, in
  one sentence.
- **One headline number:** the share of outside pull requests that somebody answered within two weeks. Never lead with
  the typical wait. It counts only the pull requests that got an answer, so a project that ignores most of them can
  show 15 hours.
- **No number, no guess.** Too few pull requests, or a project left out of the ranking: say that and why, in a sentence.
  Never a zero, and never a dash with no reason.
- **Say what GitHub shows, not what a project decided.** Go reviews on Gerrit, so what GitHub shows of it is not a number.
  OpenSSL adds accepted work by hand and closes the pull request, so "closed" is never written as "refused".
- **The rest comes after,** under plain headings. Long detail is folded, and stays in the page for a search engine and a
  reader without JavaScript.
- **A new number, badge, column or control has to help answer the question.** If it answers another one, leave it out.

## Few words

- Say it in words a newcomer knows: answered, merged, first pull request. The engine's words (gated, quadrant, coverage,
  tier) stay off a first screen; further down, the page explains one where it uses it.
- Say a thing once on a page.
- Round for reading: a whole percent, `15 hours`. The count it comes from stands beside it.
- Every text a reader sees is in `web/app/copy.js`, once (`tests/test_ui_copy_usage.py`). One reason or one project state
  has one wording, wherever it shows.

## One view per thing

- Each thing has one view at one address (`web/app/routes.js`). No second page, tab or panel that shows the same thing
  another way. A project's side panel draws the project page's own view, so the two cannot disagree.
- An address works on its own: opened, reloaded, shared.
- An address that has been published keeps working. When a view goes, its address moves to `RETIRED_PATHS` in `routes.js`
  and its reader is sent to what answers it now (`tests/test_static_export.py`, `web/app/tests/unit.test.mjs`).
- Links are links (`<a href>`), so a middle click and a crawler can follow them. The nav marks the page the reader is on.
  From any list, the tabs and the nav lead back to the whole list, never to a cut of it.
- The header, nav and footer are drawn once, by `web/app/components/chrome.js`, for every page
  (`tests/test_site_chrome.py`).

## Colour and contrast

- Text reaches 4.5:1 against its background, and an icon, bar or outline that means something 3:1, in the light and the
  dark theme (`tests/test_ui_contrast.py`).
- Colour never carries a meaning alone: a word or a shape says it too.
- Colours, sizes, spaces and motion come from `web/app/styles/tokens.css`, the one place that sets them.
- The theme is in force before the first paint: `theme-init.js` is first in every `<head>`.
- Fonts are the system's. The site downloads none, and figures that line up in a column use `tabular-nums`.

## Size and touch

- Anything a finger taps is at least 24 by 24 px (WCAG 2.5.8). Aim for 44 px on a phone.
- Nothing is wider than the phone, at 375 px and at 320 px. A wide table scrolls inside its own box, never the page
  (`tests/test_ui_phone_layout.py`).
- A long name is cut with an ellipsis in a row, wraps in a heading, and never squeezes what stands beside it. No rule may
  let a table cell break its words to fit (`tests/test_ui_table_wrapping.py`).
- On a phone a table of projects is a list of cards. A card grows with the reader's text size, so its answer is never
  cut. Its two lines never wrap, so all cards of a list stay equally tall; otherwise the list jumps while it scrolls
  (`cardPitch`). Any other table's rows become lines of "label: value".
- On a phone the header scrolls away and the tab bar stays. `.app-header` is at least `--header-height` tall, so nothing
  shows through between the two.
- No scroll box inside another one.

## Keyboard and screen readers

- What a mouse can do, the keyboard can: focus is always visible, `Esc` closes the top layer, and focus goes back to what
  opened it. While the panel or the shortcuts are open, the page behind them is `inert`.
- A table is a table. No `role="button"` or `tabindex` on a `<tr>`: the link in a row is what opens it. A column header
  that sorts stays a column header, with `aria-sort`. Plain text takes focus only when it has an explanation to show.
- One `h1` to a page, and no heading level skipped.
- Every input and select has a label, an `id` and a `name`.
- A count or a badge has a space before it, so a screen reader does not run it into the word ("Listed 4,080").
- A change away from the reader's focus is announced once, in a polite live region, and what it says is true.
- Motion lasts 200 ms at most, and none for a reader who asks for less.

## True on every page

- One value prints one way in every view: one formatter (`web/app/views/project.js`), one name for each measure
  (`copy.js`). Every number a page prints is a hook the export's checker works out again from the API
  (`scripts/verify_static_export.py`).
- Loading, empty and failed are three different states. Each says what happened and offers a way on; "Loading…" never
  stays. A list with nothing in it still has its page and says why.
- Every page names the snapshot it was measured in.
- A page asks no other site for anything until the reader presses the button that does
  (`tests/test_ui_no_external_resources.py`).

## Before a change ships

1. Look at the page at 375 px and at 1280 px, in both themes, and use it with the keyboard alone.
2. Count the words and the controls on its first phone screen. They should not have gone up.
3. Run the front-end tests (`node --test web/app/tests/*.test.mjs`) and the `tests/test_ui_*.py` files the change touches.
