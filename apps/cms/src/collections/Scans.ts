import type { CollectionConfig } from 'payload'

// The scan history (#31).
//
// ONE ROW PER SCAN EVENT, never one row per barcode. The history is an event
// log, so an entry keeps the reading, the time and the member it was recorded
// with. Upserting on the barcode would destroy the record of who checked the
// packet first, which is half of what the screen is for: "have we checked this
// box before, and what did it say".
//
// A MISS IS RECORDED TOO, with a null product name and both readings `unknown`.
// "We looked this up and it is not there" is the single most valuable thing not
// to repeat in a shop. A RATE LIMITED lookup writes no row at all, because a row
// claiming Open Food Facts has no data would be a lie about a call that never
// happened.
//
// BOTH the mapped prefill and the raw product are stored. Re-deriving on read
// would let a later change to `mapProduct` or to the ingredient heuristic
// silently rewrite history, which is the same defect the four state model exists
// to prevent.
//
// NOTHING HERE WRITES TO `foods`. Turning an entry into a food is slice two
// (#32), and it goes through the existing confirm-and-correct form.

export const STATUS_OPTIONS = [
  { label: 'Listed as an ingredient', value: 'contains' },
  { label: 'May be present in traces', value: 'traces' },
  { label: 'Not listed in Open Food Facts', value: 'absent' },
  { label: 'No data', value: 'unknown' },
]

const SOURCE_OPTIONS = [
  { label: 'The allergen or traces tags', value: 'tags' },
  { label: 'The ingredient heuristic', value: 'ingredients' },
  { label: 'Nothing could decide', value: 'none' },
]

const readingFields = (allergen: 'gluten' | 'dairy') => ({
  name: allergen,
  type: 'group' as const,
  fields: [
    {
      name: 'status',
      type: 'select' as const,
      defaultValue: 'unknown',
      options: STATUS_OPTIONS,
    },
    {
      // WHICH RULE PRODUCED THE VERDICT, stored rather than re-derived. The
      // screen words an `ingredients` contains more weakly than a `tags` one
      // (ADR 0001 names a false positive the heuristic accepts), so losing the
      // source would strengthen every old reading the next time it is rendered.
      name: 'source',
      type: 'select' as const,
      defaultValue: 'none',
      options: SOURCE_OPTIONS,
    },
    {
      name: 'matched',
      type: 'json' as const,
      admin: {
        description: 'The ingredient ids that fired the heuristic. Empty unless the source is it.',
      },
    },
  ],
})

export const Scans: CollectionConfig = {
  slug: 'scans',
  admin: {
    useAsTitle: 'productName',
    defaultColumns: ['productName', 'barcode', 'member', 'createdAt'],
  },
  access: {
    // HOUSEHOLD WIDE READ. The pantry is shared, so a per-member history answers
    // the question half the time: Sam checking a packet Alex already checked is
    // exactly the repeat this collection exists to prevent.
    read: ({ req }) => Boolean(req.user),
    create: ({ req }) => Boolean(req.user),
    // DENIED TO EVERYONE, both of them. ADR 0001 settles that slice one prunes
    // nothing, deliberately, and a deletable entry is a pruning feature. An
    // updatable entry is worse: it would let the reading a member acted on be
    // rewritten after the fact, which is the whole thing the event log prevents.
    update: () => false,
    delete: () => false,
  },
  hooks: {
    beforeChange: [
      // The scanning member comes from the SESSION, never from the body. The
      // endpoint already ignores a member in its own input, but the REST create
      // route is reachable directly by a signed-in member, so the rule belongs
      // here where every path goes through it.
      ({ data, req, operation }) => {
        if (operation === 'create' && req.user) return { ...data, member: req.user.id }
        return data
      },
    ],
  },
  fields: [
    {
      // NOT unique, and that is the collection's whole shape. Scanning the same
      // packet twice is two events.
      name: 'barcode',
      type: 'text',
      required: true,
      index: true,
    },
    {
      // Null on a miss. The barcode is then the only thing identifying the row,
      // which is correct: there is no product to name.
      name: 'productName',
      type: 'text',
    },
    {
      name: 'readings',
      type: 'group',
      admin: {
        description: 'What Open Food Facts said at the moment of the scan. Never a verdict.',
      },
      fields: [readingFields('gluten'), readingFields('dairy')],
    },
    {
      name: 'evidence',
      type: 'group',
      admin: {
        description: 'The raw tag arrays the reading was taken from.',
      },
      fields: [
        { name: 'allergensTags', type: 'json' },
        { name: 'tracesTags', type: 'json' },
      ],
    },
    {
      name: 'macros',
      type: 'group',
      admin: {
        description: 'The mapped prefill, as the scan produced it. Null means no figure.',
      },
      fields: [
        { name: 'calories', type: 'number' },
        { name: 'protein', type: 'number' },
        { name: 'carbs', type: 'number' },
        { name: 'fat', type: 'number' },
        { name: 'fiber', type: 'number' },
        { name: 'gramsPerServing', type: 'number' },
        {
          name: 'servingFromLabel',
          type: 'checkbox',
          defaultValue: false,
          admin: {
            description:
              'True when the weight came from the packet. False means the 100 g basis.',
          },
        },
      ],
    },
    {
      // The response verbatim. The mapped fields above are a convenience; this
      // is the record, and it is what a later session re-reads when the mapping
      // changes.
      name: 'raw',
      type: 'json',
    },
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
  ],
}
