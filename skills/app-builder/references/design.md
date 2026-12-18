# Design: apps that look finished

Every app already scrolls, edits in place, animates, loads and handles empty and error states well. Your job is the
choices only the app's purpose can settle: its look, which view fits the work, what shows first, and the words.

## The look: `set_theme`

Every app starts in the Sharable brand: plum-tinted backgrounds, berry buttons, a sky focus ring and the brand's
status colours. Pick the personality that fits what the app is for, then change only what the request calls for.

| Personality | For | Sets |
| --- | --- | --- |
| `calm` | wellbeing, bookings, community, anything personal | large corners, Geist, spacious, subtle motion |
| `professional` | sales, finance, operations, anything with a lot of rows | small corners, Inter, compact, subtle motion |
| `playful` | small businesses, events, teams, kids, hobbies | round (`full`) corners, a rounded font, comfortable, lively motion with a small celebration when work gets done |
| `bold` | marketing, launches, public sites | square (`none`) corners, Geist, comfortable, standard motion |

- **Another colour.** Change `accent` only when the person asks for a colour or names their own brand or website
  (its main colour as `accent: "#rrggbb"`, adjusted just enough if it is hard to read). `neutral` (`plum`, the
  default, or `slate`, `stone`, `zinc`) tints the backgrounds and greys. For a whole workspace, `set_workspace_brand` (admins).
- **Light or dark** follows the person's device unless they ask (`colorScheme`).
- **Don't** write CSS or a custom block to change the look. If the theme can't say it, say so and offer the closest
  setting.

## The right view for the work

| The data | Default mode |
| --- | --- |
| A status or stage people move records through | `board`, grouped by it |
| Dates things happen on (bookings, deadlines, events) | `calendar` on that date |
| Records with a photo or image | `cards` |
| Anything else, or many columns to compare | `table` |

Add the other modes that make sense; people switch between them.

## Lists

- **The title first**, then the columns people scan for, most useful first. At most seven show at first; the rest
  are a click away, so put rarely used columns last.
- **Choices with meaning.** Give status choices colours: `green` for done, won or paid; `red` for lost, overdue or
  blocked; `amber` for waiting, in progress or on hold; `sky` for open or active; `purple` for needs review or
  draft; other calm colours (`indigo`, `slate`) for the steps between. Neighbouring
  choices should differ.
- **Totals** on money and number columns people add up (`totals`).
- **Colour rules** (`highlights`) for what needs attention now: overdue in red, due today in amber.
- **Empty state** for every list, in the person's words:
  `emptyState: { title: "No bookings yet", description: "Bookings people make on your page show up here.", action: "Add a booking" }`.

## Dashboards

- Lead with the number that matters most, top left; then the trend; then the breakdown; then the list to act on.
- Give every number, chart and table a short title that says what it counts ("Bookings this week").
- Compare a number with the previous period when people will ask "is that good?" (`compare`).

## Words and icons

- Labels in plain words ("Due date", not `due_date`); buttons that say what they do ("Add booking").
- An icon on every menu item: `calendar`, `users`, `inbox`, `chart`, `dashboard`, `box`, `ticket`, `cart`, `truck`,
  `cash`, `tasks`, `star`, `tag`, `file`, `folder`, `map`, `settings`.
- Sample rows that look real: real-sounding names, plausible amounts and dates spread over the coming weeks.

## Before you show it

Run `review_design` and fix every finding; it checks all of the above. "Polish this app" means the same.
