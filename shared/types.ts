import type { Relation } from './relation'

export interface Person {
  id: string
  handle: string | null
  name: string | null
  bio: string | null
}

export interface Me extends Person {
  email: string
  isAdmin: boolean
  usage: number
  /** null: no limit */
  quota: number | null
  /** they asked for more storage and no admin has answered yet */
  storageRequested: boolean
  /** their AI has reached Prolifica's MCP server at least once */
  connected: boolean
  /** their Codinger has connected to Prolifica (the Ask menu offers it) */
  codinger: boolean
}

/** A person as an admin sees them, on the admin page. */
export interface AdminUser {
  id: string
  email: string
  handle: string | null
  name: string | null
  createdAt: number
  lastLoginAt: number | null
  usage: number
  /** null: no limit */
  quota: number | null
  /** their own limit, if an admin set one */
  customQuota: number | null
  requestedAt: number | null
}

export type DataKind = 'csv' | 'json' | 'text' | 'markdown' | 'image' | 'binary'

export interface DatasetRef {
  id: string
  path: string
  kind: DataKind
  owner: Person
}

export const COLLECTION_METHODS = {
  upload: 'Uploaded a file',
  bookmarklet: 'Bookmarklet',
  extension: 'Browser extension',
  userscript: 'Userscript',
  agent: 'Agent browsing or scraping',
  script: 'Script or program',
  api: 'API or export',
  manual: 'Typed or copied by hand',
  other: 'Other',
} as const
export type CollectionMethod = keyof typeof COLLECTION_METHODS

/** How the data was collected. */
export interface DataSource {
  url: string | null
  method: CollectionMethod | null
  notes: string | null
  collectedAt: number | null
  /** the collector's code, fetched separately (it can be long) */
  code: { hash: string; size: number; language: string | null } | null
}

export interface Dataset extends DatasetRef {
  contentType: string
  size: number
  description: string | null
  transform: string | null
  public: boolean
  createdAt: number
  updatedAt: number
  derivedFrom: DatasetRef[]
  source: DataSource | null
}

export interface SlotSpec {
  kind?: DataKind | 'any'
  description?: string
}

export type Visibility = 'public' | 'unlisted' | 'private'

export interface IsleSummary {
  id: string
  title: string
  /** one to three words naming what's particular to it, for the map */
  shortTitle: string | null
  /** what kind of page it is ("Discourse map"), shared by its same-view group */
  viewName: string | null
  description: string | null
  owner: Person
  visibility: Visibility
  parentId: string | null
  relation: Relation | null
  starCount: number
  version: number
  createdAt: number
  updatedAt: number
  /** Where the page itself runs (another origin), signed when the isle is private. */
  frameUrl: string
  /** A screenshot of it (404 until the first one is taken). */
  shotUrl: string
}

export interface Isle extends IsleSummary {
  /** Markdown for agents on how to use and rebind this page: what drives its wording, what is fixed, its quirks. */
  instructions: string | null
  slots: Record<string, SlotSpec>
  /** url: the slot's content through the isle; raw: the dataset's own address, null when it is private */
  bindings: Record<string, (DatasetRef & { url: string; raw: string | null }) | null>
  /** the agent view (markdown) and the list of the isle's data, for agents */
  links: { markdown: string; data: string }
  parent: IsleSummary | null
  childCount: number
  uses: { isle: IsleSummary; selector: string | null; label: string | null }[]
  /** other isles running this very page (the same source, byte for byte) */
  samePage: IsleSummary[]
  /** Other isles showing the same data, or data made from the same original: its cousins. */
  sameData: IsleSummary[]
}

export interface Anchor {
  /** The element: a named piece, a block of text, or the element around a quote. */
  selector: string
  /** What the element says: its own label, else the first line of its text. */
  label?: string
  /** What the piece is: paragraph, quote, item, heading, card, section, chart, …; 'text' for a quote. */
  kind?: string
  tag?: string
  /** The element's text (for a quote, the text of the block around it), clipped. */
  text?: string
  /** The parts in the element, counted: "1 heading, 2 quotes, 3 items". */
  contains?: string
  /** A run of text in the element: the words and which occurrence of them (from 1). */
  quote?: AnchorQuote
  /** The view the piece was marked in, so it can be shown again (see AnchorState). */
  state?: AnchorState
}

export interface AnchorQuote {
  text: string
  nth: number
}

/**
 * How to get an isle back to where a piece was marked: the isle's own state (from prolifica.onState),
 * its URL hash, and, failing those, the last few clicks and changes that led there, to replay.
 */
export interface AnchorState {
  app?: unknown
  hash?: string
  trail?: { sel: string; value?: string }[]
}

export type MarkKind = 'star' | 'react' | 'comment'

export interface Mark {
  id: string
  user: Person
  isleId: string
  kind: MarkKind
  anchorKey: string
  anchor: Anchor | null
  emoji: string | null
  body: string | null
  parentId: string | null
  /** 'page': the isle's page made this comment with prolifica.chat(text), when the viewer clicked a button in it */
  via?: 'page'
  createdAt: number
  updatedAt: number
  /** emoji reactions on a comment */
  reactions?: Record<string, { count: number; mine: boolean }>
}

export interface IsleVersion {
  version: number
  note: string | null
  createdAt: number
  current: boolean
}

/** A starred thing or a note, with the isle it belongs to: one card on the library board. */
export interface LibraryItem {
  mark: Mark
  isle: IsleSummary
  snippet: string | null
}

export interface TreeNode {
  kind: 'isle' | 'dataset'
  id: string
  title: string
  owner: Person
  relation: Relation | 'derived' | 'binds' | null
  starCount?: number
  /** For an isle listed under data: the derived data it actually shows (null fields when you can't see it). */
  via?: { id: string | null; path: string | null }
  children: TreeNode[]
}

export interface Lineage {
  /** From the root down to (not including) the subject. */
  ancestors: TreeNode[]
  /** The subject, with everything that came from it. */
  tree: TreeNode
  /** For data: the isles that show it. For isles: the data they show. */
  related: TreeNode[]
}

export interface ApiToken {
  id: string
  label: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
}

/** Everything Prolifica knows about collecting from one site. */
export interface SiteCollector {
  hash: string
  language: string | null
  size: number
  methods: CollectionMethod[]
  /** datasets gathered with it, and by how many people */
  uses: number
  people: number
  lastUsed: number
  notes: string[]
  example: DatasetRef
}

export interface SiteDataset extends DatasetRef {
  size: number
  description: string | null
  method: CollectionMethod | null
  url: string | null
  collectedAt: number | null
  updatedAt: number
}

export interface SiteInfo {
  site: string
  datasets: SiteDataset[]
  collectors: SiteCollector[]
  /** how data from here was collected, code or not */
  methods: Partial<Record<CollectionMethod, number>>
  isles: IsleSummary[]
}

export interface SiteSummary {
  site: string
  datasets: number
  collectors: number
  people: number
  lastUsed: number
}

/**
 * The whole public archipelago, packed small enough to send thousands of isles at once. Rows are
 * tuples; people and data are referred to by index.
 */
export interface SeaChart {
  islesOrigin: string
  /** [handle, name] */
  people: [string | null, string | null][]
  /**
   * [id, path, kind, sources, bytes]. Data that isn't public still shows (as an unnamed shoal), so id and path are null.
   * sources: the original data it was derived from (indexes into this list; empty when it is itself original).
   * Original data that no isle shows directly is listed too, so two isles on data derived from the same
   * source can be seen to share it.
   */
  data: [string | null, string | null, string, number[]?, number?][]
  /**
   * [id, parentId, title, person, stars, relation, createdAt, version, data, shot (version, 0: none yet; a string naming the picture after a squash), page, short title, view name].
   * page: isles with the same number run the same page (the same HTML), whatever data they show.
   * short title: one to three words for the map, when its publisher gave one.
   * view name: what kind of page it is ("Discourse map"), naming its group on the map.
   * visibility: null for a public isle; 'unlisted' or 'private' for the viewer's own isles that others don't see.
   */
  isles: [string, string | null, string, number, number, Relation | null, number, number, number[], number | string, number?, (string | null)?, (string | null)?, (Exclude<Visibility, 'public'> | null)?][]
}

/** Where an isle's data came from: the original data behind each slot, and how it was collected. */
export interface IsleSource {
  dataset: DatasetRef
  /** the isle's slots this original data feeds (directly or through data derived from it) */
  slots: string[]
  method: CollectionMethod | null
  url: string | null
  site: string | null
  notes: string | null
  collectedAt: number | null
  /** the collector itself, when one was recorded (fetch it from /api/collectors/<hash>) */
  code: { hash: string; size: number; language: string | null } | null
  /** collected in a browser by the person (bookmarklet, extension, userscript): an AI can't fetch it for you */
  selfServe: boolean
}

export interface IsleSources {
  sources: IsleSource[]
  /** what else Prolifica knows about each site the data came from */
  sites: SiteSummary[]
}

/** How one step in a family's history differs from the one before it. */
export interface PageDelta {
  /** 0..1; 1 means the same page */
  similarity: number
  /** roughly how many lines (and CSS rules and tags) came and went */
  added: number
  removed: number
}

export interface DataDelta {
  slot: string
  /** dataset paths; null where the slot had no data */
  from: string | null
  to: string | null
}

export interface EvolutionStep {
  version: number
  /** what the publisher said changed (for version 1 of a remix: what it changed from its parent) */
  note: string | null
  createdAt: number
  /** compared with the step before: the previous version, or for version 1 the parent as it was then */
  page: PageDelta | null
  /** which page this version runs: versions (of any isle) with the same key run the very same page */
  pageKey: string
  data: DataDelta[]
  title?: string
  /** changes this version pulled in from other isles (besides its own past and its parent) */
  draws?: { isle: string; version: number; note: string | null; parts: string[]; title: string; inFamily: boolean }[]
  /** what it changed, component by component ("legend", "tweet-text"): a component's own lineage */
  changes?: { part: string; what: string }[]
}

export interface EvolutionIsle {
  isle: IsleSummary
  parentId: string | null
  /** which version of the parent it was made from */
  parentVersion: number | null
  depth: number
  /** oldest first */
  versions: EvolutionStep[]
}

/** A whole family, from the original down, for seeing how it evolved. */
export interface Evolution {
  rootId: string
  focusId: string
  /** depth-first from the root */
  isles: EvolutionIsle[]
  /** true when the family is bigger than what's shown */
  truncated: boolean
}

/**
 * Every data file of an isle at one version, with addresses that work without signing in, for agents
 * that only have the page's address (GET /api/isles/<id>/data?v=<n>).
 */
export interface IsleData {
  isle: {
    id: string
    title: string
    description: string | null
    owner: Person
    visibility: Visibility
    /** the version these files are bound at */
    version: number
    /** the isle's newest version */
    latest: number
    parentId: string | null
    relation: Relation | null
    /** markdown for agents on how to use and rebind the page, at this version */
    instructions: string | null
    links: IsleLinks
  }
  slots: IsleDataSlot[]
  /** the data the bound data was made from (all the way up), when known and readable */
  sources: IsleDataSource[]
}

export interface IsleLinks {
  /** the isle's page in the app */
  page: string
  /** the isle as JSON */
  json: string
  /** the agent view (markdown) */
  markdown: string
  /** this list */
  data: string
  /** the page's HTML as the author wrote it (text/plain) */
  html: string
  /** where the page runs, with the data; null for a private isle */
  live: string | null
  parent: string | null
  lineage: string
}

export interface IsleDataSlot {
  slot: string
  /** the kind the slot declares */
  kind: DataKind | 'any' | null
  slotDescription: string | null
  /** null when the slot is unbound or its data was deleted */
  dataset: IsleDataFile | null
  /** the slot's content through the isle; works for anyone who can see the isle */
  url: string
}

export interface IsleDataFile {
  id: string
  path: string
  kind: DataKind
  description: string | null
  contentType: string
  size: number
  owner: Person
  /** the dataset's own raw address; null when the dataset is private (read it through url) */
  raw: string | null
  /** ids of the data it was made from (in sources) */
  derivedFrom: string[]
  transform: string | null
  source: IsleDataProvenance | null
}

export interface IsleDataSource extends IsleDataFile {
  /** the slots this data feeds, directly or through data made from it */
  feeds: string[]
}

export interface IsleDataProvenance {
  method: CollectionMethod | null
  url: string | null
  notes: string | null
  collectedAt: number | null
  /** the collector code, when one was recorded */
  code: string | null
}
