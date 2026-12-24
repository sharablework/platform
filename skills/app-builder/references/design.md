# Design: apps that look finished

Every app already scrolls, edits in place, animates, loads and handles empty and error states well. Your job is the
choices only the app's purpose can settle: its look, which view fits the work, what shows first, and the words.

## The look: `set_theme`

Every app starts with the Sharable brand accent (`sharable`: berry buttons, sky focus ring, and the brand's status
colours). Pick the personality that fits what the app is for, then compose only the axes the request calls for.

| Personality | For | Sets |
| --- | --- | --- |
| `calm` | wellbeing, bookings, community, anything personal | warm `stone` neutral, `blended` menu, `flat` cards, large corners, `serif`, spacious, subtle motion |
| `professional` | sales, finance, operations, anything with a lot of rows | cool `slate` neutral, `subtle` menu, `bordered` cards, small corners, `inter`, compact, subtle motion |
| `playful` | small businesses, events, teams, kids, hobbies | `plum` neutral, `tinted` menu, `elevated` cards, round (`full`) corners, `rounded`, comfortable, lively motion with a small celebration when work gets done |
| `bold` | marketing, launches, public sites | `zinc` neutral, deep `accent` menu, `bordered` cards, square (`none`) corners, `geist`, comfortable, standard motion |

- **Composable theme axes.** Override any individual axis on top of a personality:
  - `accent`: a palette name (`sharable`, `indigo`, `blue`, `sky`, `cyan`, `teal`, `green`, `lime`, `amber`, `orange`, `red`, `rose`, `pink`, `purple`, `violet`, `slate`) or a brand colour as `#rrggbb` (adjusted automatically if needed for contrast). Change only when the person asks for a colour or names their brand. For a whole workspace, `set_workspace_brand` (admins).
  - `neutral`: `plum`, `slate`, `stone`, `zinc` (tints backgrounds, borders and greys).
  - `navStyle`: `blended`, `subtle`, `tinted`, `dark`, `accent` (sidebar treatment; `accent` derives a deep sidebar from the chosen accent).
  - `surface`: `flat`, `bordered`, `elevated` (card hairline, crisp border, or soft elevation).
  - `radius`: `none`, `small`, `medium`, `large`, `full`; `density`: `compact`, `comfortable`, `spacious`; `motion`: `subtle`, `standard`, `lively`.
  - `font`: 20 curated web fonts — 5 core self-hosted presets (`inter`, `geist`, `rounded`, `serif`, `mono`) plus 15 on-demand web fonts (`plus-jakarta`, `dm-sans`, `manrope`, `work-sans`, `ibm-plex-sans`, `open-sans`, `roboto`, `lato`, `montserrat`, `poppins`, `outfit`, `space-grotesk`, `playfair`, `lora`, `merriweather`).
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

- Lead with 2–4 KPI `metric` tiles (`span: 3` or `4`) in Row 1, top left; then 1–2 `chart` blocks (`span: 6` or `12`) for trends and breakdowns; then an optional full-width (`span: 12`) summary `table` or focused filtered list to act on.
- Never make a dashboard with no `metric` or `chart` blocks, never embed multiple unfiltered lists already in the sidebar, never place non-picker `view` blocks in narrow spans (`span < 12`), and never add a top markdown heading that repeats the page title.
- Give every number, chart and table a short title that says what it counts ("Bookings this week").
- Compare a number with the previous period when people will ask "is that good?" (`compare`).

## Words and icons

- Labels in plain words ("Due date", not `due_date`); buttons that say what they do ("Add booking").
- An icon on every menu item: `calendar`, `users`, `inbox`, `chart`, `dashboard`, `box`, `ticket`, `cart`, `truck`,
  `cash`, `tasks`, `star`, `tag`, `file`, `folder`, `map`, `settings`.
- Sample rows that look real: real-sounding names, plausible amounts and dates spread over the coming weeks.

## Before you show it

Run `review_design` and fix every finding; it checks all of the above. "Polish this app" means the same.
