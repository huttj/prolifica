import { COLLECTION_METHODS, type Anchor, type DataSource, type IsleSummary, type SlotSpec, type Visibility } from '../shared/types'
import { familyOffers } from '../shared/features'
import { imagesIn } from '../shared/images'
import { appOrigin, islesOrigin, quotaFor } from './auth'
import { checkIsle, shootLater } from './shots'
import { applyJsonSets, applyTextEdits, EditError, grepLines, type TextEdit } from '../shared/edits'
import { parseCsv, parseCsvRows } from '../shared/csv'
import { appendAt, derive, getAt, mergeAt, shapeOf, toCsv, type Fields, type Where } from '../shared/jsondata'
import { runExpression } from '../shared/transform'
import { Db, type UserRow } from './db'
import { fetchOut } from './fetchout'
import { Store, StoreError, fmtBytes, type Layer, type SourceInput } from './store'
import { mergeOnUpdate, resolveBindings } from '../shared/relation'

/**
 * The MCP endpoint: JSON-RPC over POST, stateless, never streams (the desktop.fyi shape).
 * Whoever is asking was settled before we got here: an OAuth grant or a personal key, both
 * arrive as ctx.props.userId.
 */

const PROTOCOL = '2025-06-18'
const SERVER = { name: 'prolifica', title: 'Prolifica', version: '0.1.0' }

type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: Record<string, unknown> }

const reply = (id: Rpc['id'], result: unknown) => Response.json({ jsonrpc: '2.0', id: id ?? null, result })
const fail = (id: Rpc['id'] | null, code: number, message: string, status = 200) => Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status })

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
const text = (value: unknown, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 1) }] as Content[],
  isError,
})

export const GUIDE = `# Prolifica, for agents

Prolifica is an archipelago of small pages ("isles") over people's data. Everything you
make here is public by default and can be remixed by anyone.

## Data
- Each person has a few MB (see whoami). Data is any file: csv, json, markdown, text, images.
- Paths are folders: "tweets/2024.csv". Writing to an existing path replaces it.
- Organize as it goes in. Before writing, list_data to see the person's folders and put new data
  where it belongs: one folder per subject or collection ("x-threads/bike/"), the raw capture and
  what you derived from it side by side, short lowercase names that say what's inside
  ("thread.json", "analysis.json", not "data2.json"). If the layout has drifted, suggest a tidier
  one; update_data with a new path moves a file without touching its contents or lineage, and
  update_data with items moves or re-describes many in one call.
- Files people drop in the upload box land in uploads/. When you work with one, file it first: move it
  (update_data with a new path) into the folder where it belongs, next to related data, with a name and
  a short description that say what's inside, then derive from it there. uploads/ is an inbox, not a home.
- A transformation is just new data with derived_from (the inputs) and transform. Write the
  transform as one plain sentence saying what you did; if a prompt did it, add the prompt after a
  blank line (people see the sentence, the prompt is folded away). Keep the original; derive,
  don't overwrite.
- Keep descriptions short: one or two sentences for data, two to four for an isle, split into short
  paragraphs with blank lines. Say what it is and what it shows; leave instructions and prompts out.
- Say how original data was collected with source: url (where), method (bookmarklet,
  extension, userscript, agent, script, api, upload, manual, other), collected_at, notes
  (what's in and what was left out) and code: the bookmarklet, scraper or script itself, in
  full, so anyone can collect more the same way. If you scraped it, the code you ran is the
  code. Data gathered by identical code is linked up automatically.
- Files on disk (when you have a shell): ask api_key for a 30-minute key and send them with curl,
  rather than pasting big contents into write_data. The same key downloads a dataset to process it.
- To look at something on the web (the images in a thread, a page, a JSON file), use fetch_url: it
  runs on the server, images come back as images, up to 10 at a time. save_as keeps one as data with
  its source. Your own sandbox may not reach the web; fetch_url does.
- Before collecting from a website, call site with its URL: it returns the collectors that have
  worked there (with code) and the data already gathered from it. Reuse before you rewrite.
- Data is private until something public shows it. Publishing a public isle bound to your
  private data makes that data public, and the data it was derived from; say so to the person
  before you do it. When no public isle shows it any more (the isle goes private or is deleted),
  data that went public that way goes private again; data the person made public stays public.

## Isles
An isle is ONE self-contained HTML page plus named data slots. The page never embeds the
data: it asks for it by slot name, so anyone can run their own data through it.

    <script>
      const rows = await prolifica.data('tweets')   // csv -> array of objects (numbers parsed)
      // json -> parsed value, text/markdown -> string, image -> URL string
      // prolifica.dataUrl('tweets') gives the raw URL, prolifica.bindings the dataset info
    </script>

- Declare slots when publishing: slots: { tweets: { kind: "csv", description: "one row per tweet: date, text, likes" } }
  and bind them: bindings: { tweets: "<dataset id>" }. Describe the columns you rely on, so
  a rebinder knows what shape of data fits.
- Use <script type="module"> (top-level await works) and libraries from a CDN
  (https://cdn.jsdelivr.net/npm/..., https://esm.sh/...). No build step.
- Put data-pid="something-stable" on the pieces people will want to star or comment on
  (each chart, card, control). Element marks anchor to those; without them anchors fall
  back to brittle positional selectors.
- If the page has views (tabs, filters, a selected item, a time window), tell Prolifica how to
  read and restore them, so a comment on a piece in another view can bring it back:
    prolifica.onState({ get: () => ({ tab, filter }), set: (st) => { tab = st.tab; filter = st.filter; render() } })
  Keep the state small and JSON-able. Without it, the URL hash and replayed clicks are tried.
- A button can ask for an agent's help: on a click, call
    if (prolifica.canChat) await prolifica.chat('Move ADO 716245 to Ready for QA')
  In Prolifica this makes a comment on the isle, by the viewer, on the piece the button is in
  (or { on: element }); agents find it with comments() (via: 'page'). Put all an agent needs
  in the text. 1 to 4000 characters; the viewer must be signed in.
- Link cards for any web page (most sites refuse a fetch from a browser):
    const p = await (await fetch('https://prolifica.app/api/unfurl?url=' + encodeURIComponent(link))).json()
  gives { url, final_url, title, description, site_name, image, image_source, fetched_at, error }.
  image is the page's image copied to Prolifica (use it in <img src>), or null. Previews are kept
  30 days; new links are limited to 60 a minute for each viewer, so ask only for visible links.
- Make it work at any width and in light and dark (prefers-color-scheme). Size charts from
  their container and redraw on resize (a ResizeObserver): isles are shown full-size, as
  thumbnails and inside other pages, and may first run before they have a size.
- Don't rely on localStorage for anything important; isles share one origin.

## Remixing (the point of the place)
- Same page, new data: publish_isle with from=<isle> (or parent=<isle>) and new bindings,
  no html. That's a "rebind", and it stands on the same island group as its parent.
- Same data, new look: parent=<isle>, new html, keep bindings. That's a "restyle".
- Both: parent=<isle>, new html, new bindings. A "remix".
- A remix means a real change to how the page looks or works. If you only need different words in
  the page for different data (a city's name, a title, a date range, a unit), don't fork the page to
  swap them: those belong in the data. Make the page read them from a slot (a small "meta" JSON is
  fine) — update the original in place if it's yours, otherwise publish that as a restyle — and then
  rebind. The next person with their own data can then use the page as it is.
- Always pass a note saying what you changed, on a remix as on an update: people compare a family's
  steps side by side, and the note is what tells them why each one exists.

## Getting the relations right (they draw the family graph)
- parent: the isle you started from. Set once, when the remix is made; never change it later.
- An update to your own isle (id + note) is a new version on the same line.
- draws_from: when a version brings in changes from another isle that isn't its parent — a sibling
  remix's new feature, a newer version of the original, a fix someone else made — pass
  draws_from: [{isle, version, note: what you took}] on the publish (or edit_isle) that brings them in.
  Works with no other change too (publish_isle with id and draws_from only) to record it afterwards.
- squash_versions rewrites your own isle's history: a run of versions (or all of them, leaving one v1)
  becomes one version holding the run's latest page, and later ones are renumbered. Remixes made from
  those versions and isles that drew from them are repointed for you. Only when the person asks for it.
- uses: specific pieces (an element, a chart) you lifted from other isles into yours.
- changes: alongside the note, list what changed part by part — [{part: "legend", what: "clicking an
  entry selects its posts"}] — naming parts by their data-pid. Pass parts on draws_from too, so one
  component (a legend, a sidebar) can be followed from isle to isle.
- from copies a page as it is at that moment; the rebind doesn't follow later fixes on its own.
  When you fix a page that more of your isles run, pass propagate: true on that publish_isle or
  edit_isle: each of your isles on the old page gets the new one as a version drawing from it (other
  people's isles are never changed; they see the newer page in get_isle). Otherwise edit each, and give
  each one draws_from the isle/version the change came from, with the same part names.
- view: "same" or "new" whenever you pass html with a parent (see above).
- short_title: always give one when you publish (new isle, remix or rebind) or make a remix with
  edit_isle. One to four words, under about 24 characters, naming what's particular to this isle,
  its content not its format ("Kennewick", "Bike assault", "Paul Graham pushback"). It is the isle's
  name on the map; without it the map cuts the title down itself, and siblings that share an opening
  ("Anatomy of a …") all end up reading alike. Fix a missing one with publish_isle id + short_title.
- view_name: what kind of page it is ("Discourse map", "City guide"): its format, which names its group
  on the map. Give it when you make a new page; a rebind inherits it. A remix that gives the same view_name
  as its parent's group stays in that group, a little apart: a kind of page evolves. Give a new view_name
  only when the remix makes a different kind of page.
- When you do pass html, say what you changed with view: "same" (you only adapted it to the data or
  fixed something small; it is the same view) or view: "new" (it looks or works differently). If you
  don't say, a near-identical page counts as the same view.
- Always pass parent when you build on someone's isle, and uses=[{isle, selector, label}] for
  the pieces you borrowed from elsewhere (starred elements especially). That is how the
  lineage trees get drawn and how credit flows.
- Update your own isle in place with id=<isle> and a short note saying what changed; each
  update keeps the old version, and people can look back through the history. An update's
  slots and bindings name only the slots that change: the others stay as they are. In
  bindings, null unbinds a slot; in slots, null removes the slot and unbinds its data (do
  that when new html stops reading a slot).

## Instructions for agents
An isle can carry instructions: a short markdown file (16 KB at most) written for agents, about that one page. What
drives its wording (which data fields), what is fixed in the page, the quirks that take an hour to find
in 90 KB of HTML. get_isle returns them first. Read them before you rebind, remix or edit an isle, and
trust them over a guess from the page. They go with the page: a rebind, a remix and a propagated page
get the instructions of the isle the page came from, unless you give new ones.
- Write them for every page you make, and update them when you learn something about a page or change
  it: instructions (the whole text) on publish_isle or edit_isle, or instruction_edits on edit_isle for a
  few lines. A change to the instructions only does not make a new version.
- About the page, not the data: slots and the fields it reads, the wording each meta field fills, the
  text that is fixed in the page, limits (sizes, counts), what breaks and how to avoid it. Keep them
  short and specific; the slot descriptions already list the columns.

## Small changes are cheap
Don't read or resend a whole page to change a few words. get_isle with grep (or lines) returns just the
matching lines; edit_isle applies exact find/replace edits on the server (to your isle as a new version,
or as_remix to publish your own version of someone else's); edit_data sets fields in a JSON dataset by
path ("city.name", "topics[3].title") or edits text data in place. Then check_isle.

## Big data stays on the server
Nothing you can do with a path, a field list or a filter should pass through your output.
- Reading: read_data with shape: true first (keys, array lengths, the fields rows have, a sample row),
  then path, fields, where and rows to read only what you need. JSON comes back compact.
- Reshaping: derive_data runs a JSONata expression (jsonata.org) over one dataset ($) or several named
  ones ($posts, $scores) on the server and saves the result, lineage and expression kept. For example:
    slim the posts:     messages.{"id": id, "who": author.handle, "text": text, "likes": likes}
    scores onto posts:  ($by := $scores{$string(i): $}; $posts.messages.$merge([$, $lookup($by, $string(id))]))
                        (from: {"posts": <export id>, "scores": <scores id>}; index one side by key, as here,
                        rather than filtering it inside a loop, which is slow on big data)
    count by category:  messages{category: $count(id)}
  read_data takes an expression too, to look before you save. select, fields and where are shortcuts.
  Expressions are for a part of the data or a small change: one stops after a million steps (a filter
  over about 100,000 rows; a sort or a join of about 10,000). To sort, join or reshape all of a big
  dataset, download it (api_key gives a curl command), run your own code, and send the result back.
- Adding: edit_data append adds rows to an array; merge joins patches onto rows by a key field
  (key "id", rows [{id: 12, score: 3}]), so you send only your new fields and the text stays put. Build
  an analysis up in a few appends rather than one huge write_data.

## Test what you publish
Before publishing over data you shaped, publish_isle with dry_run: true shows each slot next to the shape
of the data that would fill it, slots the page reads that nothing fills, and which private data would go
public. When rebinding, get_isle lists other_pages_in_family: pages elsewhere in its family that this one
has never run (a later one may already read its wording from data), so pick the page before you bind.
check_isle opens an isle in a real browser and returns a screenshot with its script errors, failed
requests and how each data slot loaded. After every publish_isle, check it (at desktop width, and at
390 for phones when layout matters). If there are errors, a slot failed, or the page is empty or
wrong, fix the data or the page, update in place (id + note) and check again until it's right.

## Running someone's data through an isle
Data almost never arrives in the exact shape a page expects. Read the isle's slot descriptions (and its
HTML, to see which fields it really uses), then write a transformed copy of the person's data that fits
(derived_from the originals, transform saying how) and bind that. Never overwrite their originals. Prefer
a rebind (from + parent, same page); change the page only when the data can't be made to fit it.

Other versions of the isle may do more. get_isle lists features_elsewhere_in_family (named parts its
relatives have and it lacks) and other_pages_in_family (pages it has never run, with the notes saying what
changed). The person chose this isle for what it does: improvements to that same purpose (a fix, a better
control, a phone layout, wording read from data) come along without asking: start from that page (from +
parent) or bring the parts in with draws_from. A feature that changes what the page is for, or who it's
for, is their call: before publishing, ask in a line per feature whether they want it. Say which you took.

## The person's taste
library() returns what they've starred (whole isles and single elements, with the element's
markup) and what they've commented. When you make something new for them, look there first
and lean on those pieces: they are their go-tos.

## Marks
star and comment take an optional selector to mark one element instead of the page, and an
optional quote (words as the page shows them) to mark just that run of text in it. comments()
gives each comment the piece it is on: its kind, label, quote, the text around it and what it
contains. Emoji reactions go on comments only (react takes a comment id). Comments come in
layers (mine, author, following, everyone) so busy isles stay quiet.

A comment with via: 'page' is a request for an agent: the person clicked a button in the isle
("Do it", "Move ADO 716245 to Ready for QA") and the page made the comment with
prolifica.chat(text). Its body says what to do; its piece (on) is where the button was, with
the text around it. When you have done what it asks, reply to it with what you did.

## Images in comments and asks
People paste images into comments and into what they ask you. Each is their image data (in
pasted/), written in the text as ![image](/api/data/<id>/raw); comments() lists them per comment
as images. Look at one with read_data(id): you get the picture itself. To show an image in a
comment of yours, upload it as data and put the same link in the body; whoever can see the
comment can then see it, and the data stays private otherwise.`

const s = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })

const ANCHOR_PROPS = {
  selector: s('CSS selector of one element in the isle, e.g. [data-pid="mood-chart"]. Omit to mean the whole page.'),
  label: s('A short human name for that element, e.g. "mood over time chart"'),
  quote: s('Words in that element (or in the page, with no selector) to mark just that run of text, copied exactly as the page shows them'),
  nth: { type: 'integer', description: 'Which occurrence of the quote in the element, from 1 (default 1)' },
}

const SOURCE_SCHEMA = {
  type: 'object',
  description: 'How the data was collected. Record it whenever you know: where, how, and the code if any was used.',
  properties: {
    url: s('Where it came from (the page, site, API or file location)'),
    method: s('How it was collected', { enum: Object.keys(COLLECTION_METHODS) }),
    notes: s('What was collected and what was left out, limits, caveats'),
    collected_at: s('When (ISO date)'),
    code: s('The collector itself: the bookmarklet, userscript, scraper or script that gathered it, in full'),
    code_language: s('e.g. javascript, python, bookmarklet'),
  },
  additionalProperties: false,
}

const FIELDS_SCHEMA = {
  description: 'Keep only these fields of each row (or of the object): ["id", "text", "author.name"] (nested ones keep their nesting), or {"new name": "source.path"} to rename',
  anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'object', additionalProperties: { type: 'string' } }],
}
const WHERE_SCHEMA = {
  type: 'array',
  description: 'Keep only rows matching every condition',
  items: obj({ field: s('Field path in the row, e.g. "likes" or "author.handle"'), op: s('Default eq', { enum: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists', 'missing', 'in'] }), value: { description: 'What to compare with (a list for in)' } }, ['field']),
}

const fieldsOf = (v: unknown): Fields | undefined =>
  Array.isArray(v) ? v.map(String) : v && typeof v === 'object' ? (Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x)])) as Record<string, string>) : undefined
const whereOf = (v: unknown): Where[] | undefined => (Array.isArray(v) ? (v.filter((w) => w && typeof w === 'object' && typeof w.field === 'string') as Where[]) : undefined)

const drawsOf = (v: unknown) =>
  Array.isArray(v)
    ? v.filter((d) => d && typeof d === 'object' && typeof (d as { isle?: unknown }).isle === 'string').map((d) => ({ isle: String(d.isle), version: Number(d.version) || undefined, note: typeof d.note === 'string' ? d.note : undefined, parts: Array.isArray(d.parts) ? d.parts.map(String) : undefined }))
    : undefined
const changesOf = (v: unknown) =>
  Array.isArray(v) ? v.filter((c) => c && typeof c === 'object' && typeof c.part === 'string' && typeof c.what === 'string').map((c) => ({ part: String(c.part), what: String(c.what) })) : undefined

const sourceOf = (v: unknown): SourceInput | undefined => {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const pick = (k: string) => (k in o ? (o[k] === null ? null : String(o[k])) : undefined)
  return { url: pick('url'), method: pick('method'), notes: pick('notes'), collectedAt: pick('collected_at'), code: pick('code'), codeLanguage: pick('code_language') }
}

const TOOLS = [
  {
    name: 'guide',
    description: 'How Prolifica works for agents: data, isles (pages with data slots), remixing, marks. Read this once before making or remixing isles.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'api_key',
    description:
      'A key that lasts 30 minutes, for an agent with a shell (Claude Code, Codinger) to send files from disk with curl, or download data to process it with its own code, instead of putting their contents in a tool call. It acts as the person on /api. Returns the key and the curl commands.',
    inputSchema: obj({ for: s('What it is for, e.g. "upload the scraped tweets"') }),
  },
  {
    name: 'whoami',
    description: 'The signed-in person: handle, storage used and left, links, and counts of their data and isles.',
    inputSchema: obj({}),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_data',
    description: "List the person's data (or another person's public data), optionally inside a folder.",
    inputSchema: obj({ folder: s('Folder path, e.g. "tweets"'), handle: s("Someone else's handle, to list their public data") }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'read_data',
    description:
      'Read one dataset: its details and contents (text formats as text, paged by characters; images as images). For big JSON or CSV, ask for shape first, then read just the part you need with path, fields, where and rows, or a JSONata expression.',
    inputSchema: obj({
      id: s('Dataset id'),
      shape: { type: 'boolean', description: 'JSON/CSV: instead of the contents, what is in it: keys and types, array lengths, the fields rows have and one sample row' },
      expression: s('JSON/CSV: a JSONata expression (jsonata.org) to read through, e.g. messages[likes > 10].{"id": id, "text": text} or $count(messages). Instead of path, fields and where.'),
      path: s('JSON: only what is at this path, e.g. "messages" or "thread.posts[0]"'),
      fields: FIELDS_SCHEMA,
      where: WHERE_SCHEMA,
      rows: s('When the selection is an array: just these rows, e.g. "0-99" (0-based, inclusive)'),
      compact: { type: 'boolean', description: 'JSON comes back without indentation (default true); false returns the file as stored' },
      offset: { type: 'integer', description: 'Character offset for long text' },
      limit: { type: 'integer', description: 'Characters to return (default 60000)' },
      collector_code: { type: 'boolean', description: 'Include the code it was collected with (default true)' },
    }, ['id']),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'write_data',
    description:
      'Save data (create, or replace the file at that path / that id). For a transformation, pass derived_from and transform so the lineage is kept. Counts against the person\'s storage.',
    inputSchema: obj(
      {
        path: s('Folder path and file name, e.g. "tweets/mood.csv". The extension sets the type.'),
        content: s('The contents, as text (csv, json, markdown, ...)'),
        base64: s('Or the contents base64-encoded, for images and other binary files'),
        content_type: s('MIME type, when the extension does not say'),
        description: s('What this is, in one short sentence: shape, columns, source'),
        derived_from: { type: 'array', items: { type: 'string' }, description: 'Ids of the datasets this was made from' },
        transform: s('How it was made from those: one sentence first; if a prompt was used, add it after a blank line (it is shown folded)'),
        public: { type: 'boolean', description: 'Make it public now (default: private until a public isle shows it)' },
        source: SOURCE_SCHEMA,
        id: s('Replace this dataset (instead of going by path)'),
      },
      ['path'],
    ),
  },
  {
    name: 'fetch_url',
    description:
      'Fetch web addresses on the server: look at images (they come back as images), pages and files without them passing through your workspace. Give urls to look at up to 10 at once, or one url with save_as to keep it as data (source recorded).',
    inputSchema: obj({
      urls: { type: 'array', items: { type: 'string' }, description: 'Up to 10 http(s) addresses to look at (images, json, text, html)' },
      url: s('One address (the same as urls with one item; needed with save_as)'),
      save_as: s('Keep it as data at this path, e.g. "x-threads/pg/media/123.jpg" (counts against storage)'),
      description: s('With save_as: what it is, in one short sentence'),
      notes: s('With save_as: anything worth recording about where it came from'),
      public: { type: 'boolean', description: 'With save_as: make it public now' },
      limit: { type: 'integer', description: 'Characters of text to return per address (default 20000)' },
    }),
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  {
    name: 'update_data',
    description:
      'Rename/move a dataset (to reorganize folders), change its description, transform or provenance (source), or make it public/private, without touching its contents. For many at once (a reorganization), pass items: one call, each item reported on its own.',
    inputSchema: obj({
      id: s('Dataset id (for one; or use items)'),
      path: s('New path'),
      description: s('New description: one or two short sentences'),
      transform: s('New transform (derived data): a sentence, then a blank line and the prompt if there was one'),
      public: { type: 'boolean' },
      source: SOURCE_SCHEMA,
      items: {
        type: 'array',
        description: 'Up to 200 updates in one call, each {id, path?, description?, transform?, public?, source?}. Applied in order; one failing does not stop the rest.',
        items: obj({ id: s('Dataset id'), path: s('New path'), description: s('New description'), transform: s('New transform'), public: { type: 'boolean' }, source: SOURCE_SCHEMA }, ['id']),
      },
    }),
  },
  {
    name: 'delete_data',
    description: 'Delete one of the person\'s datasets. Refused while an isle still shows it.',
    inputSchema: obj({ id: s('Dataset id') }, ['id']),
    annotations: { destructiveHint: true },
  },
  {
    name: 'site',
    description:
      'Before collecting data from a website, ask here: how people have collected from it (methods, notes, and the collector code itself, most trusted first), what data from it already exists, and the isles built on it. Without a site, lists the sites data has come from.',
    inputSchema: obj({
      site: s('A site or any URL on it, e.g. "x.com" or "https://x.com/someone/status/1"'),
      code: { type: 'boolean', description: 'Include each collector\'s code (default true; the top 3)' },
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'browse',
    description: 'Find public isles: newest or most starred, by text, or by person.',
    inputSchema: obj({
      query: s('Words in the title or description'),
      handle: s("Only this person's isles"),
      sort: s('recent (default) or stars', { enum: ['recent', 'stars'] }),
      limit: { type: 'integer', description: 'Default 20' },
      mine: { type: 'boolean', description: "The person's own isles, private ones included" },
    }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_isle',
    description: 'One isle: its instructions for agents (how to use and rebind the page), details, slots, bound data, parent, what it borrowed, and (by default) its HTML source. Read this before remixing.',
    inputSchema: obj({
      id: s('Isle id'),
      source: { type: 'boolean', description: 'Include the whole HTML (default true, unless grep or lines is given). Pages can be large: for a small change, grep for what you need and use edit_isle.' },
      grep: s('Return only the page lines matching this pattern (a regex, case-insensitive), numbered, with a little context'),
      context: { type: 'integer', description: 'Lines of context around each grep match (default 2)' },
      lines: s('Return just these page lines, e.g. "120-180"'),
    }, ['id']),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'edit_isle',
    description:
      'Change a few things in an isle\'s page (or its instructions for agents) without resending it: exact find/replace edits applied on the server. On your own isle a page change becomes a new version (with note); with as_remix it publishes your own version of any isle (parent set for you). Each find must match exactly once unless all: true. Use get_isle with grep to find the text first, then check_isle. version_note changes the note of an existing version of your isle, with no new version.',
    inputSchema: obj({
      id: s('Isle id'),
      edits: { type: 'array', description: 'Edits to the page, applied in order', items: obj({ find: s('Exact text to find (include enough around it to be unique)'), replace: s('What to put instead'), all: { type: 'boolean', description: 'Replace every occurrence' } }, ['find', 'replace']) },
      instructions: s('Instructions for agents about this page, in markdown, 16 KB at most: what drives its wording, what is fixed, its quirks (the whole text; "" clears them). Default: the ones of the isle the page came from'),
      instruction_edits: { type: 'array', description: 'Find/replace edits to the instructions, applied in order (instead of instructions)', items: obj({ find: s('Exact text to find'), replace: s('What to put instead'), all: { type: 'boolean' } }, ['find', 'replace']) },
      note: s('What changed, for the version history (or, as a remix, what you changed from the original)'),
      version_note: obj({ version: { type: 'integer', description: 'The version (default: the latest)' }, note: s('The new note for that version ("" clears it)') }, ['note']),
      view: s('"same" if the page is still the same view (adapted to data, small fixes), "new" if it now looks or works differently', { enum: ['same', 'new'] }),
      as_remix: { type: 'boolean', description: 'Publish the edited page as a new isle with this one as its parent, instead of updating it' },
      title: s('With as_remix: the new isle\'s title'),
      short_title: s('With as_remix, always: one to four words naming what is particular to it, its name on the map'),
      bindings: { type: 'object', description: 'With as_remix: slot -> dataset id for the new isle (default: keep the original\'s)', additionalProperties: { type: 'string' } },
      changes: { type: 'array', description: 'What this version changed, part by part: [{part, what}], part being a component of the page (use its data-pid when it has one, e.g. "legend", "selected-tweet"). Lets people follow one component\'s history across the family.', items: obj({ part: s('The component'), what: s('What changed in it') }, ['part', 'what']) },
      propagate: { type: 'boolean', description: 'When this changes the page of your own isle: give the same new page to your other isles that ran the old one (each gets a version drawing from this one). Others\' isles are never touched.' },
      draws_from: { type: 'array', description: 'Other isles this version pulls changes from (not its parent): e.g. you brought in a sibling remix\'s new sidebar. [{isle, version (default: its latest), note: what you took}]. Shown as a converging edge in the family graph.', items: obj({ isle: s('Isle id'), version: { type: 'integer' }, note: s('What you took from it'), parts: { type: 'array', items: { type: 'string' }, description: 'Which components you took (data-pid names)' } }, ['isle']) },
    }, ['id']),
  },
  {
    name: 'edit_data',
    description:
      'Change a dataset in place without resending it: set or remove fields of JSON data by path ("city.name", "topics[3].title"), append rows to an array, merge new fields onto rows by a key (send only the scores, the server keeps the text), or exact find/replace edits on any text data. Append and merge work on CSV too. Keeps its id, description, source and lineage; isles bound to it show the change.',
    inputSchema: obj({
      id: s('Dataset id'),
      append: obj({ path: s('JSON: the array to add to, e.g. "rows" (omit when the data is an array at the top; created if missing)'), rows: { type: 'array', description: 'Rows to add at the end' } }, ['rows']),
      merge: obj({
        path: s('JSON: the array whose rows to update (omit when the data is an array at the top)'),
        key: s('The field that identifies a row, e.g. "id"'),
        rows: { type: 'array', description: 'Patches, each with the key field plus the fields to set: [{"id": 12, "score": 3}]', items: { type: 'object' } },
        upsert: { type: 'boolean', description: 'Add patches that match no row as new rows (default: report them)' },
      }, ['key', 'rows']),
      set: { type: 'array', description: 'For JSON data', items: obj({ path: s('Dot path with [n] for arrays, e.g. "city.name" or "wards[2].members"'), value: { description: 'The new value (any JSON)' }, remove: { type: 'boolean', description: 'Delete it instead' } }, ['path']) },
      edits: { type: 'array', description: 'For any text data (csv, markdown, json as text)', items: obj({ find: s('Exact text to find'), replace: s('What to put instead'), all: { type: 'boolean' } }, ['find', 'replace']) },
    }, ['id']),
  },
  {
    name: 'derive_data',
    description:
      'Make a new dataset from data you can read, on the server, without its contents passing through you. Either a JSONata expression (jsonata.org) over one source ($) or several named ones ($posts, $scores: join, reshape, count; for a part of the data, since an expression stops after a million steps), or the shortcuts select, fields, where and limit over one source. Saves JSON, or CSV when the path ends in .csv; derived_from is set to the sources and transform keeps the expression, so it can be read and re-run.',
    inputSchema: obj({
      from: {
        description: 'The source: a dataset id (it is $ in the expression), or several as {name: id} (each is $name, and $ is all of them as one object)',
        anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: { type: 'string' } }],
      },
      path: s('Where to save the new data, e.g. "x-threads/bike/thread.json"'),
      expression: s('JSONata, e.g. messages.{"id": id, "text": text}; see the guide for joins'),
      select: s('Shortcut, one source: the part to take, e.g. "messages" (default: all of it)'),
      fields: FIELDS_SCHEMA,
      where: WHERE_SCHEMA,
      limit: { type: 'integer', description: 'Shortcut: at most this many rows' },
      kind: s('json or csv (default: from the path\'s extension)', { enum: ['json', 'csv'] }),
      description: s('What the new data is, in one short sentence'),
      transform: s('One sentence saying what it is made of (the expression is added after it for you)'),
      public: { type: 'boolean', description: 'Make it public now (default: private until a public isle shows it)' },
    }, ['from', 'path']),
  },
  {
    name: 'check_isle',
    description:
      'Open an isle in a headless browser and see it: a screenshot, script and console errors, failed requests, how each data slot loaded, and the visible text. Use it after every publish_isle to test what you made, and fix until it is clean.',
    inputSchema: obj({
      id: s('Isle id'),
      width: { type: 'integer', description: 'Window width in px (default 1280; 390 for a phone)' },
      height: { type: 'integer', description: 'Window height in px (default 800)' },
      dark: { type: 'boolean', description: 'Use the dark colour scheme' },
      wait: { type: 'integer', description: 'Extra milliseconds to wait after loading before looking (default 1500)' },
    }, ['id']),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'publish_isle',
    description:
      'Publish an isle (an HTML page with data slots), update your own (id), or remix someone\'s (parent). For a rebind (same page, new data) pass from or parent plus bindings and no html. dry_run checks the bindings against the slots first, publishing nothing. Read guide first.',
    inputSchema: obj({
      dry_run: { type: 'boolean', description: 'Publish nothing: report each slot with the data that would be bound (its kind and shape next to the slot description), slots the page reads but nothing fills, and which of your private data would become public (with the data it was derived from)' },
      html: s('The whole page. Reads data with await prolifica.data("slot").'),
      title: s('Title'),
      short_title: s('Always give one. One to four words (under ~24 characters) naming what is particular to this one ("Kennewick", "Bike assault", "Paul Graham pushback"): its name on the map, which already shows what kind of page it is'),
      view_name: s('What kind of page this is, the format not the content, in one to three words ("Discourse map", "City guide", "Concept map"). Names its group on the map. A rebind inherits its parent\'s. A remix with the same view_name as its parent\'s group stays in that group; give a new one only when a remix makes a different kind of page.'),
      description: s('What it shows, in two to four short sentences (blank lines between paragraphs). The data shape it expects goes in the slot descriptions, not here.'),
      slots: { type: 'object', description: 'Slot name -> { kind: csv|json|text|markdown|image|any, description }. On an update (id), only the slots you name change: the others stay, and null removes a slot and unbinds its data. A new isle (parent or from) gets exactly these', additionalProperties: { type: ['object', 'null'] } },
      bindings: { type: 'object', description: 'Slot name -> dataset id. On an update (id), only the slots you name change: the others keep their data, and null unbinds a slot. A new isle (parent or from) gets exactly these', additionalProperties: { type: ['string', 'null'] } },
      instructions: s('Instructions for agents about this page, in markdown, 16 KB at most: what drives its wording, what is fixed, its quirks (the whole text; "" clears them). Default: the ones of the isle the page came from'),
      parent: s('The isle this builds on (sets the lineage). An isle of yours with no parent can be given one later, once'),
      from: s('Take the page from this isle instead of passing html'),
      uses: { type: 'array', description: 'Pieces borrowed from other isles', items: obj({ isle: s('Isle id'), ...ANCHOR_PROPS }, ['isle']) },
      visibility: s('public (default), unlisted, or private', { enum: ['public', 'unlisted', 'private'] }),
      id: s('Update this isle of yours in place (keeps the old version)'),
      note: s('What changed, in a sentence or two. For an update: what this version changed. For a new remix: what you changed from the original and why. Shown in the family\'s evolution view, so be specific ("swapped in Kennewick\'s data; city name now read from meta.city").'),
      view: s('With html and a parent: "same" if you only adapted the page to new data or fixed something small, "new" if it now looks or works differently. "same" makes it a rebind, in its parent\'s island group; a "new" view stays in that group too when it keeps its parent\'s view_name.', { enum: ['same', 'new'] }),
      changes: { type: 'array', description: 'What this version changed, part by part: [{part, what}], part being a component of the page (use its data-pid when it has one, e.g. "legend", "selected-tweet"). Lets people follow one component\'s history across the family.', items: obj({ part: s('The component'), what: s('What changed in it') }, ['part', 'what']) },
      propagate: { type: 'boolean', description: 'When this changes the page of your own isle: give the same new page to your other isles that ran the old one (each gets a version drawing from this one). Others\' isles are never touched.' },
      draws_from: { type: 'array', description: 'Other isles this version pulls changes from (not its parent): e.g. you brought in a sibling remix\'s new sidebar. [{isle, version (default: its latest), note: what you took}]. Shown as a converging edge in the family graph.', items: obj({ isle: s('Isle id'), version: { type: 'integer' }, note: s('What you took from it'), parts: { type: 'array', items: { type: 'string' }, description: 'Which components you took (data-pid names)' } }, ['isle']) },
    }),
  },
  {
    name: 'delete_isle',
    description: "Delete one of the person's isles. Remixes of it stay.",
    inputSchema: obj({ id: s('Isle id') }, ['id']),
    annotations: { destructiveHint: true },
  },
  {
    name: 'squash_versions',
    description:
      "Rewrite the history of one of the person's isles: squash a run of its versions into one (by default all of them, so the isle has a single v1). The squashed version keeps the run's latest page and data, with their notes, changes and draws gathered up; the run's earlier pages leave the history. Later versions are renumbered to follow it, and remixes made from any renumbered version, and other isles' versions that drew from one, are repointed to the new numbers so they stay in order. Only neighbours merge: to merge v2 and v4, squash 2 to 4.",
    inputSchema: obj({
      id: s('Isle id'),
      from: { type: 'integer', description: 'First version of the run (default 1)' },
      to: { type: 'integer', description: 'Last version of the run (default the latest)' },
      note: s('The squashed version\'s note (default: the run\'s notes joined; "" for none)'),
    }, ['id']),
    annotations: { destructiveHint: true },
  },
  {
    name: 'lineage',
    description: 'The family tree of an isle (ancestors, every remix below it, the data it shows) or of a dataset (what it was derived from, what was derived from it, the isles that show it).',
    inputSchema: obj({ isle: s('Isle id'), data: s('Dataset id') }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'library',
    description: "The person's starred isles and elements (with each element's markup) and their comments: their taste. Look here before designing something new for them.",
    inputSchema: obj({ kind: s('star or comment (default both)', { enum: ['star', 'comment'] }), limit: { type: 'integer' } }),
    annotations: { readOnlyHint: true },
  },
  {
    name: 'star',
    description: 'Star (or unstar) an isle or one element of it, for the person\'s library.',
    inputSchema: obj({ isle: s('Isle id'), ...ANCHOR_PROPS, on: { type: 'boolean', description: 'false to unstar (default true)' } }, ['isle']),
  },
  {
    name: 'react',
    description: 'Toggle an emoji reaction on a comment.',
    inputSchema: obj({ isle: s('Isle id'), comment: s('Comment id'), emoji: s('One emoji'), on: { type: 'boolean' } }, ['isle', 'comment', 'emoji']),
  },
  {
    name: 'comment',
    description: 'Comment on an isle or one element of it, or reply to a comment.',
    inputSchema: obj({ isle: s('Isle id'), body: s('The comment (markdown)'), ...ANCHOR_PROPS, reply_to: s('Comment id to reply to') }, ['isle', 'body']),
  },
  {
    name: 'comments',
    description: "Stars and comments (with their reactions) on an isle, per element. Comments by layer: mine, author, following (default), everyone. A comment with via: 'page' is a request the person made with a button in the isle (prolifica.chat), meant for an agent: its body says what to do, and on is the piece the button was in.",
    inputSchema: obj({ isle: s('Isle id'), layer: s('Which comments', { enum: ['mine', 'author', 'following', 'everyone'] }) }, ['isle']),
    annotations: { readOnlyHint: true },
  },
]

const storageLeft = (env: Env, user: UserRow, used: number) => {
  const q = quotaFor(env, user)
  return Number.isFinite(q) ? { left: fmtBytes(Math.max(0, q - used)), quota: fmtBytes(q) } : { left: 'unlimited', quota: 'unlimited' }
}

const sourceBrief = (src: DataSource | null) =>
  src ? { url: src.url, method: src.method, notes: src.notes, collected_at: src.collectedAt ? new Date(src.collectedAt).toISOString().slice(0, 10) : null, has_code: !!src.code } : null

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined)
const anchorOf = (a: Record<string, unknown>): Anchor | null => {
  const selector = str(a.selector) ?? (str(a.quote) ? 'body' : undefined)
  if (!selector) return null
  return { selector, label: str(a.label), ...(str(a.quote) ? { kind: 'text', quote: { text: str(a.quote)!, nth: Number(a.nth) || 1 } } : {}) }
}
/** A marked piece as an agent reads it: the element, and the words when the mark is on a run of text. */
const pieceOf = (key: string, a: Anchor | null) =>
  key ? { selector: a?.selector ?? key, label: a?.label ?? null, kind: a?.kind ?? null, quote: a?.quote ?? null, text: a?.text ?? null, contains: a?.contains ?? null } : null

function b64decode(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64.replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function b64encode(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export async function handleMcp(request: Request, env: Env, userId: string, ctx?: ExecutionContext): Promise<Response> {
  if (request.method === 'GET') return new Response('This MCP server answers POSTed JSON-RPC; it does not stream.', { status: 405, headers: { allow: 'POST, DELETE' } })
  if (request.method === 'DELETE') return new Response(null, { status: 200 })
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST, DELETE' } })

  const user = await new Db(env.DB).userById(userId)
  if (!user) return fail(null, -32000, 'That account is gone', 401)

  let rpc: Rpc
  try {
    rpc = (await request.json()) as Rpc
  } catch {
    return fail(null, -32700, 'Parse error', 400)
  }
  if (Array.isArray(rpc)) return fail(null, -32600, 'One request at a time, please', 400)
  if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return fail(null, -32600, 'Invalid request', 400)
  const params = rpc.params ?? {}
  // remember that this person's AI is connected (once a day is plenty)
  if (!user.mcp_seen_at || Date.now() - user.mcp_seen_at > 86_400_000) {
    const seen = new Db(env.DB).markMcpSeen(user.id)
    if (ctx) ctx.waitUntil(seen)
    else await seen
  }

  switch (rpc.method) {
    case 'initialize':
      return reply(rpc.id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {}, resources: {} },
        serverInfo: SERVER,
        instructions: `You act as ${user.handle ? '@' + user.handle : user.email} on Prolifica: their data (a few MB), their isles (small HTML pages bound to data by named slots), and their library of starred pieces. Read the guide tool once before making or remixing an isle. Build on what exists: browse and get_isle before writing from scratch, pass parent when remixing, and check library() for the person's go-tos.`,
      })
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return new Response(null, { status: 202 })
    case 'ping':
      return reply(rpc.id, {})
    case 'tools/list':
      return reply(rpc.id, { tools: TOOLS })
    case 'resources/list':
      return reply(rpc.id, { resources: [{ uri: 'prolifica://guide', name: 'Prolifica for agents', mimeType: 'text/markdown', description: 'Data, isles, remixing and marks' }] })
    case 'resources/read':
      if (params.uri === 'prolifica://guide') return reply(rpc.id, { contents: [{ uri: 'prolifica://guide', mimeType: 'text/markdown', text: GUIDE }] })
      return fail(rpc.id, -32002, 'No such resource')
    case 'prompts/list':
      return reply(rpc.id, { prompts: [] })
    case 'tools/call': {
      const name = typeof params.name === 'string' ? params.name : ''
      const args = (params.arguments ?? {}) as Record<string, unknown>
      try {
        return reply(rpc.id, await callTool(env, request, user, name, args, ctx))
      } catch (e) {
        if (!(e instanceof StoreError)) console.error('mcp tool failed', name, e)
        return reply(rpc.id, text(e instanceof Error ? e.message : String(e), true))
      }
    }
    default:
      return fail(rpc.id, -32601, `Unknown method ${rpc.method}`)
  }
}

async function callTool(env: Env, request: Request, user: UserRow, name: string, args: Record<string, unknown>, ctx?: ExecutionContext) {
  const store = new Store(env, request, user)
  const app = appOrigin(request, env)
  const isleLink = (i: Pick<IsleSummary, 'id'>) => `${app}/i/${i.id}`
  const brief = (i: IsleSummary) => ({
    id: i.id, title: i.title, description: i.description, by: i.owner.handle, url: isleLink(i), stars: i.starCount,
    relation: i.relation, parent: i.parentId, visibility: i.visibility, updated: new Date(i.updatedAt).toISOString(),
  })

  switch (name) {
    case 'guide':
      return text(GUIDE)

    case 'api_key': {
      const db = new Db(env.DB)
      if ((await db.liveShortTokens(user.id)) >= 10) throw new StoreError(429, 'Ten short-lived keys are live already; use one of them, or wait for some to expire')
      const { token, expiresAt } = await db.createApiToken(user.id, `30 min: ${String(args.for ?? 'an agent').slice(0, 80)}`, 30 * 60 * 1000)
      const auth = `-H "authorization: Bearer ${token}"`
      return text({
        key: token,
        expires_at: new Date(expiresAt!).toISOString(),
        curl: {
          download: `curl -s ${auth} -o rows.json "${app}/api/data/<data id>/raw"`,
          upload: `curl -s ${auth} -H "content-type: text/csv" --data-binary @rows.csv "${app}/api/data?path=folder/rows.csv"`,
          replace_contents: `curl -s -X PUT ${auth} --data-binary @rows.csv "${app}/api/data/<data id>/content"`,
          describe_or_move: `curl -s -X PATCH ${auth} -H "content-type: application/json" -d '{"path":"new/path.csv","description":"..."}' "${app}/api/data/<data id>"`,
          publish: `curl -s ${auth} -H "content-type: application/json" -d @isle.json "${app}/api/isles"  # isle.json: the publish_isle arguments (html, title, slots, bindings, id to update, ...)`,
        },
        note: 'Set content-type to the file\'s type (image/png, application/json, text/markdown, ...). Keep the key out of files you save or publish.',
      })
    }

    case 'whoami': {
      const { bytes } = await store.usage(user.id)
      const counts = await env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM datasets WHERE owner_id = ?1 AND deleted_at IS NULL) AS data, (SELECT COUNT(*) FROM isles WHERE owner_id = ?1 AND deleted_at IS NULL) AS isles`,
      ).bind(user.id).first<{ data: number; isles: number }>()
      return text({
        handle: user.handle, name: user.name, email: user.email,
        storage: { used: fmtBytes(bytes), ...storageLeft(env, user, bytes) },
        data: counts?.data ?? 0, isles: counts?.isles ?? 0,
        profile: user.handle ? `${app}/@${user.handle}` : `${app}/settings (pick a handle)`,
        library: `${app}/library`,
      })
    }

    case 'list_data': {
      let ownerId = user.id
      if (str(args.handle)) {
        const other = await new Db(env.DB).userByHandle(str(args.handle)!.replace(/^@/, ''))
        if (!other) throw new StoreError(404, `No one is @${args.handle}`)
        ownerId = other.id
      }
      const list = await store.listDatasets({ ownerId, folder: str(args.folder) })
      return text(list.map((d) => ({ id: d.id, path: d.path, kind: d.kind, size: fmtBytes(d.size), description: d.description, public: d.public, derived_from: d.derivedFrom.map((p) => p.id), source: sourceBrief(d.source), url: `${app}/d/${d.id}` })))
    }

    case 'read_data': {
      const { dataset, row } = await store.getDataset(String(args.id ?? ''))
      const code = dataset.source?.code && args.collector_code !== false ? await store.collectorCode(dataset.id) : null
      const info = {
        id: dataset.id, path: dataset.path, kind: dataset.kind, content_type: dataset.contentType, size: fmtBytes(dataset.size), description: dataset.description,
        transform: dataset.transform, derived_from: dataset.derivedFrom.map((d) => ({ id: d.id, path: d.path })), public: dataset.public,
        source: dataset.source ? { ...sourceBrief(dataset.source), code } : null,
        url: `${app}/d/${dataset.id}`,
        ...(dataset.path.startsWith('uploads/') && dataset.owner.id === user.id
          ? { file_it: 'Dropped in through the upload box. Before working from it, move it where it belongs among their data (list_data for their folders; update_data with a new path and a short description).' }
          : {}),
      }
      const obj = await store.getBlob(row.blob)
      if (!obj) return text({ ...info, error: 'The bytes are missing' }, true)
      if (dataset.kind === 'image' && dataset.size <= 1024 * 1024 && dataset.contentType !== 'image/svg+xml') {
        const bytes = new Uint8Array(await obj.arrayBuffer())
        return { content: [{ type: 'text', text: JSON.stringify(info) }, { type: 'image', data: b64encode(bytes), mimeType: dataset.contentType }] as Content[], isError: false }
      }
      if (dataset.kind === 'binary' || dataset.kind === 'image') return text({ ...info, note: 'Binary data; not shown as text' })
      let all = await obj.text()
      const selection: Record<string, unknown> = {}
      const structured = dataset.kind === 'json' || dataset.kind === 'csv'
      const expression = str(args.expression)
      const slicing = !!(args.shape || expression || str(args.path) || args.fields || args.where || str(args.rows))
      if (slicing && !structured) throw new StoreError(400, 'shape, expression, path, fields, where and rows work on JSON and CSV data; read text with offset and limit')
      if (expression && (str(args.path) || args.fields || args.where)) throw new StoreError(400, 'Give an expression, or path, fields and where, not both')
      if (structured && (slicing || (dataset.kind === 'json' && args.compact !== false))) {
        let value: unknown
        try {
          value = dataset.kind === 'csv' ? parseCsv(all) : JSON.parse(all)
        } catch {
          if (slicing) throw new StoreError(400, "That data isn't valid JSON, so it can only be read as text (offset and limit)")
        }
        if (value !== undefined) {
          try {
            if (args.shape) return text({ ...info, length: all.length, shape: shapeOf(getAt(value, str(args.path))) })
            let v = expression ? await runExpression(expression, value) : derive(value, { path: str(args.path), fields: fieldsOf(args.fields), where: whereOf(args.where) })
            if (Array.isArray(v)) {
              selection.rows_total = v.length
              if (str(args.rows)) {
                const m = /^(\d+)\s*-\s*(\d+)$/.exec(str(args.rows)!) ?? /^(\d+)$/.exec(str(args.rows)!)
                if (!m) throw new StoreError(400, 'rows looks like "0-99"')
                const a = Number(m[1]), b = Number(m[2] ?? m[1])
                v = v.slice(a, b + 1)
                selection.rows = `${a}-${Math.min(b, a + (v as unknown[]).length - 1)}`
              }
            }
            // CSV stays CSV (the smallest way to send rows); JSON goes without indentation
            all = dataset.kind === 'csv' && Array.isArray(v) && !str(args.path) && !expression ? toCsv(v) : JSON.stringify(v)
          } catch (e) {
            if (e instanceof EditError) throw new StoreError(400, e.message)
            throw e
          }
        }
      }
      const offset = Math.max(0, Number(args.offset) || 0)
      const limit = Math.min(200_000, Math.max(1, Number(args.limit) || 60_000))
      const content = all.slice(offset, offset + limit)
      const more = offset + limit < all.length
      // the contents go in their own block, as they are, not escaped inside JSON
      return {
        content: [
          { type: 'text', text: JSON.stringify({ ...info, ...selection, offset, length: all.length, truncated: more, ...(more ? { next_offset: offset + limit } : {}) }) },
          { type: 'text', text: content },
        ] as Content[],
        isError: false,
      }
    }

    case 'write_data': {
      const path = str(args.path)
      if (!path) throw new StoreError(400, 'path is required')
      let bytes: Uint8Array<ArrayBuffer>
      if (typeof args.base64 === 'string') bytes = b64decode(args.base64)
      else if (typeof args.content === 'string') bytes = new TextEncoder().encode(args.content)
      else throw new StoreError(400, 'Give content (text) or base64')
      const d = await store.writeDataset({
        id: str(args.id), path, bytes, contentType: str(args.content_type), description: str(args.description), transform: str(args.transform),
        derivedFrom: Array.isArray(args.derived_from) ? args.derived_from.map(String) : undefined, public: bool(args.public),
        source: sourceOf(args.source),
      })
      const { bytes: used } = await store.usage(user.id)
      return text({ id: d.id, path: d.path, kind: d.kind, size: fmtBytes(d.size), public: d.public, url: `${app}/d/${d.id}`, storage_left: storageLeft(env, user, used).left, ...alreadyHad(d) })
    }

    case 'fetch_url': {
      const urls = [...(Array.isArray(args.urls) ? args.urls.map(String) : []), ...(str(args.url) ? [str(args.url)!] : [])]
      if (!urls.length) throw new StoreError(400, 'Give url or urls')
      if (urls.length > 10) throw new StoreError(400, 'At most 10 addresses at a time')
      const saveAs = str(args.save_as)
      if (saveAs && urls.length > 1) throw new StoreError(400, 'save_as keeps one address; give one url')
      const limit = Math.min(100_000, Math.max(1, Number(args.limit) || 20_000))
      const content: Content[] = []
      let shown = 0
      for (const u of urls) {
        const got = await fetchOut(u, appOrigin(request, env), islesOrigin(request, env))
        if ('error' in got) {
          content.push({ type: 'text', text: JSON.stringify({ url: u, error: got.error }) })
          continue
        }
        const { bytes, contentType, finalUrl } = got
        const info: Record<string, unknown> = { url: u, ...(finalUrl !== u ? { final_url: finalUrl } : {}), content_type: contentType, size: fmtBytes(bytes.length) }
        if (saveAs) {
          const d = await store.writeDataset({
            path: saveAs, bytes, contentType, description: str(args.description), public: bool(args.public),
            source: { url: finalUrl, method: 'agent', collectedAt: new Date().toISOString().slice(0, 10), notes: str(args.notes) },
          })
          const { bytes: used } = await store.usage(user.id)
          Object.assign(info, { saved: { id: d.id, path: d.path, kind: d.kind, url: `${app}/d/${d.id}` }, storage_left: storageLeft(env, user, used).left, ...alreadyHad(d) })
        }
        const image = /^image\/(png|jpeg|gif|webp)$/.test(contentType)
        // images are looked at, up to about 4 MB in one answer; one over 1 MB is described, not shown
        if (image && bytes.length <= 1024 * 1024 && shown + bytes.length <= 4 * 1024 * 1024) {
          shown += bytes.length
          content.push({ type: 'text', text: JSON.stringify(info) }, { type: 'image', data: b64encode(bytes), mimeType: contentType })
        } else if (image || !/^(text\/|application\/(json|xml|javascript|ld\+json|rss\+xml|atom\+xml))/.test(contentType) && !/\+json|\+xml/.test(contentType)) {
          content.push({ type: 'text', text: JSON.stringify({ ...info, note: image ? 'Too big to show here (over 1 MB, or 4 MB in this answer); ask for a smaller size, e.g. name=small on pbs.twimg.com' : 'Binary; not shown' }) })
        } else {
          const body = new TextDecoder().decode(bytes)
          content.push({ type: 'text', text: JSON.stringify({ ...info, length: body.length, truncated: body.length > limit }) }, { type: 'text', text: body.slice(0, limit) })
        }
      }
      return { content, isError: false }
    }

    case 'update_data': {
      const one = async (a: Record<string, unknown>) => {
        const d = await store.updateDatasetMeta(String(a.id ?? ''), { path: str(a.path), description: typeof a.description === 'string' ? a.description : undefined, transform: typeof a.transform === 'string' ? a.transform : undefined, public: bool(a.public), source: sourceOf(a.source) })
        return { id: d.id, path: d.path, description: d.description, public: d.public, source: sourceBrief(d.source), url: `${app}/d/${d.id}` }
      }
      if (!Array.isArray(args.items)) return text(await one(args))
      if (args.items.length > 200) return text('At most 200 items in one call; split it up.', true)
      const results = []
      for (const it of args.items as Record<string, unknown>[]) {
        try {
          const r = await one(it ?? {})
          results.push({ ok: true, id: r.id, path: r.path })
        } catch (e) {
          results.push({ ok: false, id: it?.id ?? null, error: e instanceof Error ? e.message : String(e) })
        }
      }
      const failed = results.filter((r) => !r.ok).length
      return text({ updated: results.length - failed, failed, results })
    }

    case 'delete_data':
      await store.deleteDataset(String(args.id ?? ''))
      return text('Deleted')

    case 'site': {
      if (!str(args.site)) {
        return text((await store.sites(100)).map((x) => ({ site: x.site, datasets: x.datasets, collectors: x.collectors, people: x.people, url: `${app}/s/${x.site}` })))
      }
      const info = await store.site(str(args.site)!)
      const withCode = args.code !== false
      const collectors = []
      for (const [k, c] of info.collectors.entries()) {
        collectors.push({
          methods: c.methods, language: c.language, used_for: c.uses, by_people: c.people, last_used: new Date(c.lastUsed).toISOString().slice(0, 10),
          notes: c.notes, example_data: { id: c.example.id, path: c.example.path, by: c.example.owner.handle },
          code: withCode && k < 3 ? await store.collectorByHash(c.hash) : undefined,
        })
      }
      return text({
        site: info.site,
        url: `${app}/s/${info.site}`,
        how_collected: info.methods,
        collectors,
        data: info.datasets.slice(0, 50).map((d) => ({ id: d.id, path: d.path, by: d.owner.handle, kind: d.kind, method: d.method, from: d.url, description: d.description })),
        isles: info.isles.slice(0, 20).map((i) => ({ id: i.id, title: i.title, by: i.owner.handle, url: isleLink(i) })),
        advice: collectors.length
          ? 'Reuse the top collector if it fits (it has worked here before); if you change it, save your version as the new data\'s source code.'
          : 'Nobody has collected from here yet. Whatever you write to collect it, save it as the data\'s source code so the next person can reuse it.',
      })
    }

    case 'browse': {
      let ownerId: string | undefined
      if (args.mine) ownerId = user.id
      else if (str(args.handle)) {
        const other = await new Db(env.DB).userByHandle(str(args.handle)!.replace(/^@/, ''))
        if (!other) throw new StoreError(404, `No one is @${args.handle}`)
        ownerId = other.id
      }
      const list = await store.listIsles({ ownerId, q: str(args.query), sort: args.sort === 'stars' ? 'stars' : 'recent', limit: Number(args.limit) || 20 })
      return text(list.map(brief))
    }

    case 'get_isle': {
      const id = String(args.id ?? '')
      const { isle, row } = await store.getIsle(id)
      const out: Record<string, unknown> = {
        ...brief(isle),
        instructions: isle.instructions ?? `None yet. Once you know this page, write them (instructions on publish_isle or edit_isle): what drives its wording, what is fixed, its quirks.`,
        version: isle.version,
        slots: isle.slots,
        bindings: Object.fromEntries(Object.entries(isle.bindings).map(([k, d]) => [k, d ? { id: d.id, path: d.path, kind: d.kind, by: d.owner.handle } : null])),
        parent: isle.parent ? brief(isle.parent) : null,
        remixes: isle.childCount,
        uses: isle.uses.map((u) => ({ isle: u.isle.id, title: u.isle.title, selector: u.selector, label: u.label })),
        versions: (await store.versions(id)).map((v) => ({ version: v.version, note: v.note, at: new Date(v.createdAt).toISOString() })),
        // where its data came from: what someone making their own version will need to collect, and how
        data_sources: (await store.isleSources(id)).sources.map((x) => ({ original: { id: x.dataset.id, path: x.dataset.path }, feeds: x.slots, site: x.site, method: x.method, has_collector: !!x.code, collected_by_person_in_browser: x.selfServe })),
      }
      // what the rest of its family has added: someone making their own version may want it too
      const offers = familyOffers(await store.evolution(id, { pages: false }), id)
      if (offers.features.length)
        out.features_elsewhere_in_family = {
          hint: 'Named parts other isles in this family have and this one lacks, each from the latest isle that has it. When making a version of this isle, bring in the ones that serve what it is for (draws_from that isle and version, with the parts); ask the person before adding any that would take it somewhere else.',
          from: offers.features.map((f) => ({ ...f, url: `${app}/i/${f.isle}` })),
        }
      if (offers.pages.length)
        out.other_pages_in_family = {
          hint: 'Isles in this family running a page this one never has, newest first, with the notes saying what each changed. above: one it came from, changed since; below: a remix of it; beside: another branch. An improvement to the same purpose (a fix, a better control, a phone layout, wording read from data) is worth starting from or drawing in; ask the person about ones that change what the page is for.',
          pages: offers.pages.map((p) => ({ ...p, url: `${app}/i/${p.id}` })),
        }
      const wantSlice = str(args.grep) || str(args.lines)
      if (wantSlice || args.source !== false) {
        const html = await store.blobText(row.source_blob)
        const total = html.split('\n').length
        if (str(args.grep)) {
          const g = grepLines(html, str(args.grep)!, Math.max(0, Math.min(20, Number(args.context ?? 2))))
          out.source = { lines_total: total, bytes: html.length, matches: g.matches, excerpt: g.lines }
        } else if (str(args.lines)) {
          const m = /^(\d+)\s*-\s*(\d+)$/.exec(str(args.lines)!)
          if (!m) throw new StoreError(400, 'lines looks like "120-180"')
          const a = Math.max(1, Number(m[1])), b = Math.min(total, Number(m[2]), a + 400)
          out.source = { lines_total: total, bytes: html.length, from: a, to: b, excerpt: html.split('\n').slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join('\n') }
        } else out.html = html
      }
      return text(out)
    }

    case 'edit_isle': {
      const pageBefore = (await store.getIsle(String(args.id ?? ''))).row.source_blob
      const id = String(args.id ?? '')
      const { isle, row } = await store.getIsle(id)
      const pageEdits = Array.isArray(args.edits) && args.edits.length ? (args.edits as TextEdit[]) : undefined
      const instrEdits = Array.isArray(args.instruction_edits) && args.instruction_edits.length ? (args.instruction_edits as TextEdit[]) : undefined
      const vn = args.version_note && typeof args.version_note === 'object' ? (args.version_note as { version?: unknown; note?: unknown }) : null
      if (vn && !pageEdits && !instrEdits && typeof args.instructions !== 'string' && !args.as_remix) {
        if (typeof vn.note !== 'string') throw new StoreError(400, 'version_note needs note: the new text ("" clears it)')
        const v = vn.version === undefined ? undefined : Number(vn.version)
        const out = await store.setVersionNote(id, v, vn.note)
        return text({ ...brief(out), version: out.version, url: isleLink(out), version_note: { version: v ?? out.version, note: vn.note.trim() || null } })
      }
      if (vn) throw new StoreError(400, 'Give version_note on its own, without page or instruction edits')
      if (!pageEdits && !instrEdits && typeof args.instructions !== 'string') throw new StoreError(400, 'Give edits (to the page), or instructions or instruction_edits, or version_note')
      let html: string | undefined
      let replaced = 0
      let instructions = typeof args.instructions === 'string' ? args.instructions : undefined
      try {
        if (pageEdits) ({ text: html, replaced } = applyTextEdits(await store.blobText(row.source_blob), pageEdits))
        if (instrEdits) instructions = applyTextEdits(row.instructions ?? '', instrEdits).text
      } catch (e) {
        if (e instanceof EditError) throw new StoreError(400, e.message)
        throw e
      }
      const view = args.view === 'same' || args.view === 'new' ? args.view : undefined
      const mine = row.owner_id === user.id
      if (!mine && !args.as_remix) throw new StoreError(403, `"${isle.title}" isn't yours, so it can't change in place. Pass as_remix: true to publish your own version with these edits.`)
      const { isle: out } = args.as_remix
        ? await store.publishIsle({ parent: id, html, title: str(args.title) ?? `${isle.title} (remix)`, shortTitle: str(args.short_title), bindings: args.bindings && typeof args.bindings === 'object' ? (Object.fromEntries(Object.entries(args.bindings).map(([k, v]) => [k, String(v)])) as Record<string, string>) : undefined, note: str(args.note), view, drawsFrom: drawsOf(args.draws_from), changes: changesOf(args.changes), instructions })
        : await store.publishIsle({ id, html, note: str(args.note), view, drawsFrom: drawsOf(args.draws_from), changes: changesOf(args.changes), instructions })
      shootLater(ctx, env, out.id, islesOrigin(request, env))
      const carried = args.as_remix ? {} : await carryPage(store, out.id, out.version, pageBefore, !!args.propagate, str(args.note), changesOf(args.changes), (i) => shootLater(ctx, env, i, islesOrigin(request, env)))
      return text({ ...brief(out), version: out.version, url: isleLink(out), replaced, ...(instructions !== undefined ? { instructions: out.instructions ? `saved (${out.instructions.length} characters)` : 'cleared' } : html && out.instructions ? { instructions_hint: 'The page changed and its instructions did not: if what you changed is in them, update them (instruction_edits).' } : {}), ...carried, next: html ? 'check_isle to see it' : undefined, ...(args.as_remix && !out.shortTitle ? { warning: 'No short_title, so the map will cut the title down to name it. Give it one: publish_isle with id and short_title.' } : {}) })
    }

    case 'edit_data': {
      const { dataset, row } = await store.getDataset(String(args.id ?? ''))
      if (dataset.kind === 'image' || dataset.kind === 'binary') throw new StoreError(400, 'edit_data works on text and JSON data')
      const before = await store.blobText(row.blob)
      let after: string
      const report: Record<string, unknown> = {}
      const sets = Array.isArray(args.set) && args.set.length ? args.set : null
      const append = args.append && typeof args.append === 'object' ? (args.append as { path?: string; rows?: unknown[] }) : null
      const merge = args.merge && typeof args.merge === 'object' ? (args.merge as { path?: string; key?: string; rows?: unknown[]; upsert?: boolean }) : null
      const structural = (value: unknown) => {
        if (append) report.appended = { rows: append.rows?.length ?? 0, now: appendAt(value, str(append.path), append.rows as unknown[]).length }
        if (merge) {
          const m = mergeAt(value, str(merge.path), String(merge.key ?? ''), merge.rows as unknown[], !!merge.upsert)
          report.merged = { matched: m.merged, added: m.added, unmatched: m.unmatched.length, ...(m.unmatched.length ? { unmatched_keys: m.unmatched.slice(0, 50) } : {}) }
        }
      }
      try {
        if (sets || append || merge) {
          if (dataset.kind === 'json') {
            let value: unknown
            try { value = JSON.parse(before) } catch { throw new EditError('That dataset isn\'t valid JSON, so set, append and merge can\'t be used; use edits') }
            const pretty = /\n\s+["{[\]]/.test(before.slice(0, 2000))
            if (sets) value = applyJsonSets(value, sets as never)
            structural(value)
            after = JSON.stringify(value, null, pretty ? 2 : undefined)
          } else if (dataset.kind === 'csv' && !sets) {
            if (str(append?.path) || str(merge?.path)) throw new EditError('CSV is one table: leave path out')
            // cells stay the strings they were, so nothing is reformatted but the rows you touch
            const [header = [], ...body] = parseCsvRows(before.replace(/^\uFEFF/, ''))
            const rows: Record<string, unknown>[] = body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
            structural(rows)
            after = toCsv(rows, header)
          } else throw new EditError('set works on JSON data, append and merge on JSON or CSV; use edits for text')
          if (Array.isArray(args.edits) && args.edits.length) after = applyTextEdits(after, args.edits as TextEdit[]).text
        } else after = applyTextEdits(before, args.edits as TextEdit[]).text
      } catch (e) {
        if (e instanceof EditError) throw new StoreError(400, e.message)
        throw e
      }
      if (dataset.kind === 'json') { try { JSON.parse(after) } catch { throw new StoreError(400, 'Those edits would leave the JSON invalid, so nothing was changed') } }
      const d = await store.writeDataset({ id: dataset.id, path: dataset.path, bytes: new TextEncoder().encode(after), contentType: dataset.contentType })
      return text({ id: d.id, path: d.path, size: fmtBytes(d.size), was: fmtBytes(before.length), ...report, url: `${app}/d/${d.id}` })
    }

    case 'derive_data': {
      const path = str(args.path)
      if (!path) throw new StoreError(400, 'path is required: where to save the new data')
      const named: [string, string][] =
        typeof args.from === 'string' ? [['', args.from]] : args.from && typeof args.from === 'object' ? Object.entries(args.from).map(([k, v]) => [k, String(v)]) : []
      if (!named.length) throw new StoreError(400, 'from is a dataset id, or {name: id} for several')
      if (named.length > 8) throw new StoreError(400, 'At most 8 sources')
      for (const [k] of named) if (k && !/^[A-Za-z_]\w{0,30}$/.test(k)) throw new StoreError(400, `"${k}" can't be a variable name; use letters, digits and _`)
      const sources = []
      for (const [name, id] of named) {
        const { dataset: src, row } = await store.getDataset(id)
        if (src.kind !== 'json' && src.kind !== 'csv') throw new StoreError(400, `${src.path}: derive_data works on JSON and CSV data`)
        const raw = await store.blobText(row.blob)
        let value: unknown
        try { value = src.kind === 'csv' ? parseCsv(raw) : JSON.parse(raw) } catch { throw new StoreError(400, `${src.path} isn't valid JSON`) }
        sources.push({ name, src, value })
      }
      const expression = str(args.expression)
      const fields = fieldsOf(args.fields)
      const where = whereOf(args.where)
      const limit = Number(args.limit) || undefined
      const sugar = !!(str(args.select) || fields || where?.length || limit)
      let out: unknown
      try {
        if (expression) {
          if (sugar) throw new EditError('Give an expression, or select, fields, where and limit, not both')
          const single = sources.length === 1 && !sources[0]!.name
          const all = Object.fromEntries(sources.map((x) => [x.name, x.value]))
          out = await runExpression(expression, single ? sources[0]!.value : all, single ? {} : all)
        } else {
          if (sources.length > 1) throw new EditError('With several sources, say how to combine them in an expression')
          out = derive(sources[0]!.value, { path: str(args.select), fields, where, limit })
        }
      } catch (e) {
        if (e instanceof EditError) throw new StoreError(400, e.message)
        throw e
      }
      const kind = args.kind === 'csv' || args.kind === 'json' ? args.kind : /\.csv$/i.test(path) ? 'csv' : 'json'
      if (kind === 'csv' && !Array.isArray(out)) throw new StoreError(400, 'CSV needs rows: make the result an array, or save as JSON')
      const content = kind === 'csv' ? toCsv(out as unknown[]) : JSON.stringify(out)
      const from = sources.map((x) => (x.name ? `$${x.name} = ${x.src.path}` : x.src.path)).join(', ')
      const said = expression
        ? `${str(args.transform)?.replace(/\.$/, '') ?? 'Made with a JSONata expression'}, from ${from}.\n\n${expression}`
        : str(args.transform) ??
          `${[
            str(args.select) ? `Took ${str(args.select)}` : 'Took all of it',
            where?.length ? `kept the rows where ${where.map((w) => `${w.field} ${w.op ?? 'eq'}${w.value === undefined ? '' : ' ' + JSON.stringify(w.value)}`).join(' and ')}` : '',
            limit ? `the first ${limit}` : '',
            fields ? `with only ${Array.isArray(fields) ? fields.join(', ') : Object.entries(fields).map(([to, f]) => (to === f ? to : `${f} as ${to}`)).join(', ')}` : '',
          ].filter(Boolean).join(', ')}, from ${from}.`
      const d = await store.writeDataset({
        path, bytes: new TextEncoder().encode(content), contentType: kind === 'csv' ? 'text/csv' : 'application/json',
        description: str(args.description), transform: said,
        derivedFrom: sources.map((x) => x.src.id), public: bool(args.public),
      })
      const { bytes: used } = await store.usage(user.id)
      return text({
        id: d.id, path: d.path, kind: d.kind, size: fmtBytes(d.size), rows: Array.isArray(out) ? out.length : undefined,
        from: sources.map((x) => ({ ...(x.name ? { as: '$' + x.name } : {}), id: x.src.id, path: x.src.path, size: fmtBytes(x.src.size) })),
        sample: Array.isArray(out) ? out.slice(0, 2) : undefined,
        public: d.public, url: `${app}/d/${d.id}`, storage_left: storageLeft(env, user, used).left, ...alreadyHad(d),
      })
    }

    case 'check_isle': {
      const { isle } = await store.getIsle(String(args.id ?? ''))
      const r = await checkIsle(env, isle, islesOrigin(request, env), { width: Number(args.width) || undefined, height: Number(args.height) || undefined, dark: bool(args.dark), wait: Number.isFinite(Number(args.wait)) && args.wait !== undefined ? Number(args.wait) : undefined })
      const unbound = Object.entries(isle.bindings).filter(([, d]) => !d).map(([k]) => k)
      const report = {
        isle: isle.id, version: isle.version, url: isleLink(isle), window: `${r.width}×${r.height} ${r.scheme}`,
        ok: !r.errors.length && !r.failed.length && !unbound.length && r.slots.every((x) => x.status < 400) && r.text.length > 0,
        errors: r.errors, failed_requests: r.failed,
        slots: Object.keys(isle.slots).map((k) => ({ slot: k, bound: isle.bindings[k]?.path ?? null, loaded: r.slots.find((x) => x.slot === k)?.status ?? 'not requested' })),
        overflow: r.scroll.width > r.width ? `the page is ${r.scroll.width}px wide in a ${r.width}px window (sideways scroll)` : null,
        visible_text: r.text,
      }
      return { content: [{ type: 'text', text: JSON.stringify(report, null, 1) }, { type: 'image', data: b64encode(r.image), mimeType: 'image/jpeg' }] as Content[], isError: false }
    }

    case 'publish_isle': {
      if (args.dry_run) return text(await dryRun(store, user, args))
      const pageBefore = str(args.id) ? (await store.getIsle(str(args.id)!)).row.source_blob : null
      const { isle, madePublic, madePrivate } = await store.publishIsle({
        id: str(args.id),
        html: typeof args.html === 'string' ? args.html : undefined,
        from: str(args.from),
        parent: str(args.parent),
        title: str(args.title),
        description: typeof args.description === 'string' ? args.description : undefined,
        slots: args.slots && typeof args.slots === 'object' ? (args.slots as never) : undefined,
        bindings: bindingsArg(args.bindings),
        uses: Array.isArray(args.uses) ? (args.uses as { isle: string; selector?: string; label?: string }[]).filter((u) => u && typeof u.isle === 'string') : undefined,
        visibility: str(args.visibility) as Visibility | undefined,
        note: str(args.note),
        view: args.view === 'same' || args.view === 'new' ? args.view : undefined,
        drawsFrom: drawsOf(args.draws_from),
        changes: changesOf(args.changes),
        shortTitle: typeof args.short_title === 'string' ? args.short_title : undefined,
        viewName: typeof args.view_name === 'string' ? args.view_name : undefined,
        instructions: typeof args.instructions === 'string' ? args.instructions : undefined,
      })
      shootLater(ctx, env, isle.id, islesOrigin(request, env))
      const carried = pageBefore ? await carryPage(store, isle.id, isle.version, pageBefore, !!args.propagate, str(args.note), changesOf(args.changes), (i) => shootLater(ctx, env, i, islesOrigin(request, env))) : {}
      const unbound = Object.entries(isle.bindings).filter(([, d]) => !d).map(([k]) => k)
      const missing = Object.keys(isle.slots).filter((k) => !(k in isle.bindings))
      return text({
        ...brief(isle),
        version: isle.version,
        url: isleLink(isle),
        made_public: madePublic.map((d) => d.path),
        ...(madePrivate.length ? { made_private: madePrivate.map((d) => d.path) } : {}),
        ...carried,
        warnings: [
          ...(isle.shortTitle ? [] : ['No short_title, so the map will cut the title down to name it. Give it one (one to four words, what is particular to it): publish_isle with id and short_title.']),
          ...(isle.instructions ? [] : ['No instructions for agents. Once you know the page, write them (what drives its wording, what is fixed, its quirks): publish_isle or edit_isle with id and instructions.']),
          ...(isle.instructions && typeof args.html === 'string' && typeof args.instructions !== 'string' ? ['The page changed and kept the instructions it had (or its parent\'s): if what you changed is in them, update them (edit_isle with instruction_edits).'] : []),
          ...unbound.map((k) => `slot "${k}" is bound to data that no longer exists`),
          ...missing.map((k) => `slot "${k}" has no data bound`),
        ],
      })
    }

    case 'delete_isle': {
      const { madePrivate } = await store.deleteIsle(String(args.id ?? ''))
      return madePrivate.length ? text({ deleted: true, made_private: madePrivate.map((d) => d.path) }) : text('Deleted')
    }

    case 'squash_versions': {
      const id = String(args.id ?? '')
      const out = await store.squashVersions(id, {
        from: args.from === undefined ? undefined : Number(args.from),
        to: args.to === undefined ? undefined : Number(args.to),
        note: args.note === undefined ? undefined : args.note === null ? null : String(args.note),
      })
      shootLater(ctx, env, id, islesOrigin(request, env))
      return text({
        ...brief(out.isle), version: out.isle.version, url: isleLink(out.isle),
        versions: (await store.versions(id)).map((v) => ({ version: v.version, note: v.note, at: new Date(v.createdAt).toISOString() })),
        renumbered: out.renumbered, remixes_repointed: out.remixes, draws_repointed: out.draws,
      })
    }

    case 'lineage': {
      if (str(args.isle)) return text(await store.isleLineage(str(args.isle)!))
      if (str(args.data)) return text(await store.dataLineage(str(args.data)!))
      throw new StoreError(400, 'Name an isle or a dataset')
    }

    case 'library': {
      const items = await store.library(user.id, { kind: args.kind === 'star' || args.kind === 'comment' ? args.kind : undefined, limit: Number(args.limit) || 100 })
      return text(
        items.map((it) => ({
          kind: it.mark.kind,
          isle: { id: it.isle.id, title: it.isle.title, by: it.isle.owner.handle, url: isleLink(it.isle) },
          element: it.mark.anchor,
          comment: it.mark.body,
          markup: it.snippet,
          at: new Date(it.mark.createdAt).toISOString(),
        })),
      )
    }

    case 'star': {
      const on = await store.star(String(args.isle ?? ''), { anchor: anchorOf(args), on: bool(args.on) ?? true })
      return text(on ? 'Starred' : 'Unstarred')
    }

    case 'react': {
      const on = await store.react(String(args.isle ?? ''), String(args.comment ?? ''), String(args.emoji ?? ''), { on: bool(args.on) })
      return text(on ? 'Reacted' : 'Removed')
    }

    case 'comment': {
      const m = await store.comment(String(args.isle ?? ''), String(args.body ?? ''), { anchor: anchorOf(args), replyTo: str(args.reply_to) })
      return text({ id: m.id, anchor: m.anchor, url: `${isleLink({ id: m.isleId })}#c-${m.id}` })
    }

    case 'comments': {
      const layer = (['mine', 'author', 'following', 'everyone'] as const).includes(args.layer as Layer) ? (args.layer as Layer) : 'following'
      const r = await store.marks(String(args.isle ?? ''), layer)
      return text({
        elements: r.tallies.map((t) => ({ ...(pieceOf(t.anchorKey, t.anchor) ?? { selector: null }), stars: t.stars, comments: t.comments })),
        comments: r.comments.map((c) => ({
          id: c.id, by: c.user.handle, ...(c.via ? { via: c.via } : {}), selector: c.anchor?.selector ?? (c.anchorKey || null), on: pieceOf(c.anchorKey, c.anchor), body: c.body, images: imagesIn(c.body ?? ''), reply_to: c.parentId, at: new Date(c.createdAt).toISOString(),
          reactions: Object.fromEntries(Object.entries(c.reactions ?? {}).map(([e, x]) => [e, x.count])),
        })),
        hidden_in_other_layers: r.layers.everyone - r.comments.length,
      })
    }

    default:
      throw new StoreError(400, `Unknown tool ${name}`)
  }
}

/** publish_isle's bindings: slot -> dataset id, or null to unbind the slot on an update. */
function bindingsArg(b: unknown): Record<string, string | null> | undefined {
  if (!b || typeof b !== 'object') return undefined
  return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v === null ? null : String(v)]))
}

/** What publish_isle would bind, checked against the slots, with nothing published. */
async function dryRun(store: Store, user: UserRow, args: Record<string, unknown>) {
  const basisId = str(args.id) ?? str(args.from) ?? str(args.parent)
  const basis = basisId ? await store.getIsle(basisId) : null
  const update = !!str(args.id)
  const givenSlots = args.slots && typeof args.slots === 'object' ? (args.slots as Record<string, SlotSpec | null>) : undefined
  const slots = mergeOnUpdate<SlotSpec>(basis?.isle.slots ?? {}, givenSlots, update)
  const own = Object.fromEntries(Object.entries(basis?.isle.bindings ?? {}).flatMap(([k, d]) => (d ? [[k, d.id]] : [])))
  const bindings = resolveBindings(own, bindingsArg(args.bindings), { update, slots: givenSlots })
  const visibility = str(args.visibility) ?? (str(args.id) && basis ? basis.isle.visibility : 'public')
  const html = typeof args.html === 'string' ? args.html : basis ? await store.blobText(basis.row.source_blob) : ''
  const read = new Set([...html.matchAll(/prolifica\.(?:data|dataUrl)\(\s*['"`]([\w-]+)['"`]/g)].map((m) => m[1]!))
  const problems: string[] = []
  const report = []
  const madePublic: string[] = []
  for (const slot of [...new Set([...Object.keys(slots), ...Object.keys(bindings), ...read])]) {
    const spec = slots[slot]
    const entry: Record<string, unknown> = { slot, expects: spec ? { kind: spec.kind ?? 'any', description: spec.description ?? null } : null, page_reads_it: html ? read.has(slot) : undefined }
    if (!spec) problems.push(read.has(slot) ? `the page reads slot "${slot}" but it isn't declared in slots` : `"${slot}" is bound but isn't a declared slot`)
    const did = bindings[slot]
    if (!did) {
      if (spec) problems.push(`slot "${slot}" has no data bound`)
    } else {
      try {
        const { dataset, row } = await store.getDataset(did)
        entry.data = { id: dataset.id, path: dataset.path, kind: dataset.kind, size: fmtBytes(dataset.size), public: dataset.public }
        if (spec?.kind && spec.kind !== 'any' && spec.kind !== dataset.kind) problems.push(`slot "${slot}" expects ${spec.kind} but ${dataset.path} is ${dataset.kind}`)
        if (visibility !== 'private' && !dataset.public && row.owner_id === user.id) madePublic.push(dataset.path)
        if ((dataset.kind === 'json' || dataset.kind === 'csv') && dataset.size <= 4 * 1024 * 1024) {
          const raw = await store.blobText(row.blob)
          try { entry.shape = shapeOf(dataset.kind === 'csv' ? parseCsv(raw) : JSON.parse(raw)) } catch { problems.push(`${dataset.path} isn't valid ${dataset.kind.toUpperCase()}`) }
        }
      } catch (e) {
        problems.push(`slot "${slot}": ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    report.push(entry)
  }
  return {
    dry_run: true, published: false, ok: !problems.length, problems, visibility,
    would_make_public: visibility !== 'private' ? [...madePublic, ...(await store.privateAncestors(Object.values(bindings))).map((d) => d.path)] : madePublic,
    slots: report,
    next: 'Compare each shape with what its slot description asks for; fix the data (derive_data, edit_data) and publish without dry_run.',
  }
}

/**
 * After your own isle's page changed: with propagate, give the new page to your other isles that ran the
 * old one (a version each, drawing from this one); without, say they're still on the old page.
 */
async function carryPage(
  store: Store, id: string, version: number, before: string, propagate: boolean, note: string | undefined,
  changes: { part: string; what: string }[] | undefined, shoot: (id: string) => void,
): Promise<Record<string, unknown>> {
  const { isle, row } = await store.getIsle(id)
  if (row.source_blob === before) return {}
  const others = await store.myIslesOnPage(before, id)
  if (!others.length) return {}
  if (!propagate) return { also_on_old_page: others, hint: `${others.length} more of your isles ran the old page; pass propagate: true (or publish_isle id + from) to give them this one` }
  const carried: { id: string; version?: number; error?: string }[] = []
  for (const o of others) {
    try {
      const { isle: out } = await store.publishIsle({
        id: o, sourceBlob: row.source_blob, instructions: row.instructions ?? undefined, view: 'same',
        note: `Took the page from "${isle.title}" v${version}${note ? `: ${note}` : ''}`,
        drawsFrom: [{ isle: id, version, note: note ?? 'its page' }], changes,
      })
      shoot(out.id)
      carried.push({ id: out.id, version: out.version })
    } catch (e) {
      carried.push({ id: o, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return { propagated: carried }
}

/** When a write matched data the person already had: say so, so the agent uses that one. */
function alreadyHad(d: { kept?: string; path: string; id: string }) {
  if (!d.kept) return {}
  return { already_had: `That exact file is already their data${d.path === d.kept ? '' : ` at ${d.path}`} (id ${d.id}), so no copy was made${d.path === d.kept ? ' (it was moved here from uploads/)' : ''}. Use this id; move it with update_data if it belongs elsewhere.` }
}
