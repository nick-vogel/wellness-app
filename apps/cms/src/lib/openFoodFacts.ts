// Open Food Facts -> our food model (v2 AC 17, 18).
//
// Lives here rather than in the site because `apps/site` has no test runner, and
// the MAPPING is where the bugs live. Same precedent as lib/units.ts: the
// canonical, tested domain logic lives in the cms and the site aliases to it, so
// there is one implementation and it is covered.
//
// Nothing here writes anything. A scan is a PREFILL: the member confirms or
// corrects every value before it becomes a food.

export const OFF_ENDPOINT = 'https://world.openfoodfacts.org/api/v2/product'

// THE CALLER IS THE CMS, NOT THE BROWSER (docs/adr/0001-allergen-data-source.md).
//
// The old rule here was D3: the phone calls Open Food Facts directly, so no
// barcode ever touches our cms. ADR 0001 withdraws it, because the `scans`
// collection stores the barcode in the cms anyway. `POST /api/scan` is now the
// only caller of fetchProduct.
//
// That is what makes this header possible at all. `User-Agent` is a FORBIDDEN
// header name in the Fetch spec, so a browser silently drops it; a server sends
// it. Open Food Facts asks callers to identify themselves, and this is the
// identification. No contact address goes in it.
export const OFF_USER_AGENT = 'Wellness/1.0 (self-hosted household meal planner)'

// `ingredients` is the STRUCTURED array, and `ingredients_text` is deliberately
// gone. Once absence of an allergen tag stops meaning `absent` (ADR 0001),
// nothing reads the free text: the heuristic below matches ingredient IDS, which
// is what stopped it reading `en:maltodextrin` as gluten.
const FIELDS = 'product_name,serving_size,nutriments,allergens_tags,traces_tags,ingredients'

export type OffProduct = {
  product_name?: string
  serving_size?: string
  nutriments?: Record<string, unknown>
  /** Allergens Open Food Facts believes the product CONTAINS, as taxonomy tags. */
  allergens_tags?: string[] | null
  /** Allergens it believes are present only as cross-contamination traces. */
  traces_tags?: string[] | null
  /** The structured ingredient list. `id` is a taxonomy id such as `en:wheat`. */
  ingredients?: OffIngredient[] | null
}

/**
 * One entry in the structured ingredient list.
 *
 * `ingredients` NESTS: a compound ingredient carries its own children, and that
 * is where the allergen usually is ("chocolate chips" -> "milk"). The heuristic
 * walks the whole tree for that reason.
 */
export type OffIngredient = {
  id?: string | null
  text?: string | null
  ingredients?: OffIngredient[] | null
}

export type OffResponse = {
  status?: number
  product?: OffProduct
}

/**
 * A serving weight parsed out of Open Food Facts' free-text `serving_size`.
 *
 * NOT the same parser as phase 4's parseServingWeight, and that is deliberate.
 * That one requires the grams inside PARENTHESES, which is right for a food NAME
 * ("Craisins (20g)") and wrong here: a real serving_size is usually bare ("45 g",
 * "13.8 g"). Reusing it would silently drop the most common format in the data.
 * Same discipline, different regex.
 *
 * Takes a gram figure anywhere in the string, and REFUSES anything that is not
 * one. A volume ("1 portion (330 ml)") and a count ("2 cookies") carry no gram
 * figure at all, which is what makes the refusal easy - and refusing is the whole
 * point: converting 330 ml into 330 g would be phase 4's fluid-ounce milk trap
 * exactly, a wrong serving weight that silently skews every gram entry for that
 * food forever while nothing on screen looks wrong.
 */
// Two things here are load-bearing and neither is obvious:
//
// 1. COMMA DECIMALS. Open Food Facts is European-heavy and real products carry
//    "15,2 g". Without the comma branch, `\d+` matched only the FRACTIONAL part
//    and "15,2 g" parsed as 2 GRAMS - and because that counts as a successful
//    parse, the "these are per 100 g" warning would be suppressed too. A 15.2 g
//    biscuit would save as "1 serving = 2 g", and nothing on screen would look
//    wrong. Exactly the failure this file exists to prevent.
// 2. THE LEFT BOUNDARY. `(?<![\d.,])` stops the regex matching the tail of a
//    number it has already half-consumed, which is what let "15,2" become "2".
// 3. THE FRACTIONAL GROUP IS CAPPED AT TWO DIGITS. Once a comma is a legal
//    decimal separator, "1,000 g" is ambiguous - and read as a decimal it means
//    ONE gram, a thousandfold error that would again count as a successful parse
//    and suppress the warning. A real serving weight is never quoted to three
//    decimal places, so a three-digit group is a thousands separator and the
//    whole string is refused. Refusing costs the member one typed number.
//    Guessing costs them every gram entry for that food, forever.
const SERVING_GRAMS = /(?<![\d.,])(\d+(?:[.,]\d{1,2})?)(?![\d.,])\s*(?:g|gr|grams?)\b/i

export const parseServingSize = (servingSize?: string | null): number | null => {
  if (!servingSize) return null
  const match = servingSize.match(SERVING_GRAMS)
  if (!match) return null
  const grams = Number(match[1].replace(',', '.'))
  return Number.isFinite(grams) && grams > 0 ? grams : null
}

export type MacroKey = 'calories' | 'protein' | 'carbs' | 'fat' | 'fiber'

export type Allergen = 'gluten' | 'dairy'

/**
 * What Open Food Facts is able to say about one allergen. FOUR states, never two.
 *
 * A boolean here would be the dangerous shape. `absent` and `unknown` both look
 * like "no" to a binary check, and collapsing them produces a confident
 * gluten-free claim about a product nobody has entered ingredients for. A wrong
 * "free from" that looks plausible is this feature's worst failure, so the state
 * that means "we cannot say" has to survive all the way to the screen.
 */
export type AllergenStatus =
  /** The tag is in allergens_tags. */
  | 'contains'
  /** The tag is in traces_tags: cross-contamination, not an ingredient. */
  | 'traces'
  /**
   * The TAG FIELDS are filled in and do not list it.
   *
   * ADR 0001 narrowed this: only `allergens_tags` and `traces_tags` may produce
   * it. The old rule accepted any ingredients text as evidence, which reported
   * gluten absent for Frosted Flakes and dairy absent for shredded mozzarella.
   */
  | 'absent'
  /** Nobody has filled the tag fields in. Nothing can be said. */
  | 'unknown'

// en:gluten is Open Food Facts' own rollup and is what a well-tagged product
// carries. The grain tags below are a DELIBERATE belt-and-braces addition: a
// product tagged only en:wheat would otherwise read as `absent`, and the one
// error this check must never make is a false "free from". Every extra tag can
// only move a result from absent to contains, which is the safe direction.
const TAGS: Record<Allergen, string[]> = {
  gluten: ['en:gluten', 'en:wheat', 'en:barley', 'en:rye', 'en:spelt'],
  dairy: ['en:milk'],
}

const has = (tags: string[] | null | undefined, wanted: string[]): boolean =>
  Array.isArray(tags) && tags.some((tag) => wanted.includes(tag))

/**
 * What decided a reading. The UI needs this, not just the verdict.
 *
 * `ingredients` is worded as a WEAKER claim on screen than `tags`, because the
 * heuristic below is crude by construction and ADR 0001 names a false positive
 * it accepts (an artificial cheese flavour read as dairy). A member who learns
 * the check overstates stops reading it, which costs the readings that matter.
 */
export type AllergenSource =
  /** `allergens_tags` or `traces_tags` decided it: contains, traces or absent. */
  | 'tags'
  /** The ingredient heuristic raised it to `contains`. */
  | 'ingredients'
  /** Nothing could decide. Only ever paired with `unknown`. */
  | 'none'

/** A verdict, what produced it, and the evidence, kept together. */
export type AllergenReading = {
  status: AllergenStatus
  source: AllergenSource
  /** The ingredient ids that fired the heuristic. Empty unless source is `ingredients`. */
  matched: string[]
}

// THE HEURISTIC, and it is called a heuristic on purpose
// (docs/adr/0001-allergen-data-source.md).
//
// Two more principled routes were tried in the #30 spike and both failed. Open
// Food Facts' own `allergens` property on its ingredient taxonomy is sparse (74
// of 6,455 entries, and `en:milk` is not one of them), and walking the taxonomy
// parent hierarchy never reaches barley from `en:malt-flavouring`. What caught
// both of the ADR's wrong verdicts was a substring match on the ingredient ID.
//
// That is crude, and the asymmetry is what makes it acceptable: this may only
// ever raise a verdict TO `contains`, never lower one, and it never produces
// `traces`. A false `contains` costs the member one look at the packet. A false
// `absent` costs them a reaction.
const INGREDIENT_TERMS: Record<Allergen, string[]> = {
  // `malt` is what catches Frosted Flakes, whose only gluten evidence is
  // `en:malt-flavouring` (fixture 0041192100437, allergens_tags is `[]`).
  //
  // `oat` is deliberately NOT here. Oats carry no gluten themselves, so an oat
  // ingredient is a CONTAMINATION question, and contamination is what
  // `traces_tags` is for. Matching it would fire on granola, muesli and porridge
  // alike, which is the volume of over-warning that trains a member to skim.
  gluten: ['wheat', 'barley', 'rye', 'malt', 'spelt', 'semolina', 'durum', 'triticale', 'seitan'],
  // `milk` is what catches shredded mozzarella, whose only dairy evidence is
  // `en:cultured-pasteurized-reduced-fat-milk` (fixture 0011150521369).
  dairy: ['milk', 'cheese', 'butter', 'cream', 'yogurt', 'yoghurt', 'whey', 'casein', 'lactose', 'ghee'],
}

// THE DENY LIST IS LOAD-BEARING, not a tidy-up.
//
// An earlier pass of the spike matched a regex over the free text and reported
// five wrong verdicts; three of the five were maltodextrin. Each term here names
// the ingredient it exists for.
//
// A deny term is STRIPPED from the id before the match terms are tried, rather
// than skipping the whole ingredient. Skipping would lose a real allergen that
// shares an id with a denied one: `en:peanut-butter-and-milk` must still read as
// dairy, and stripping `peanut-butter` leaves the `milk` standing.
const INGREDIENT_DENY: Record<Allergen, string[]> = {
  gluten: [
    // Maltodextrin is gluten free and matches `malt`. The ADR's worked example.
    'maltodextrin',
    // Buckwheat matches `wheat` and is not a wheat at all.
    'buckwheat',
    // Malic acid and malitol are not malt.
    'malic',
    'maltitol',
  ],
  dairy: [
    // Plant milks, all of which match `milk`.
    'coconut-milk',
    'almond-milk',
    'soy-milk',
    'soya-milk',
    'oat-milk',
    'rice-milk',
    'cashew-milk',
    'coconut-cream',
    // Nut and fruit butters, all of which match `butter`. The ADR names peanut
    // butter.
    'peanut-butter',
    'almond-butter',
    'cashew-butter',
    'nut-butter',
    'apple-butter',
    'cocoa-butter',
    'shea-butter',
    'sunflower-butter',
    // Butternut squash matches `butter` and is a vegetable.
    'butternut',
    // Cream of tartar is a salt.
    'cream-of-tartar',
  ],
}

/** Every id in the ingredient tree, flattened. Compound ingredients nest. */
const ingredientIds = (nodes: OffIngredient[] | null | undefined): string[] =>
  Array.isArray(nodes)
    ? nodes.flatMap((node) => [
        ...(typeof node?.id === 'string' && node.id.trim() !== '' ? [node.id] : []),
        ...ingredientIds(node?.ingredients),
      ])
    : []

/**
 * One spelling for an ingredient id, so the deny list can be written one way.
 *
 * Real ids are not reliably lowercase and not reliably hyphenated: fixture
 * 0041192100437 carries `en:Milled corn`, capital and space included. Without
 * this, a deny term written `coconut-milk` would miss `en:Coconut milk`, and that
 * product would read as dairy `contains` on a term the deny list exists to stop.
 */
const normalizeId = (id: string): string => id.toLowerCase().replace(/[^a-z0-9]+/g, '-')

/** The ingredient ids that name this allergen, after the deny terms are stripped. */
export const matchedIngredients = (
  product: OffProduct | null | undefined,
  allergen: Allergen,
): string[] => {
  const terms = INGREDIENT_TERMS[allergen]
  const deny = INGREDIENT_DENY[allergen]
  return ingredientIds(product?.ingredients).filter((id) => {
    const stripped = deny.reduce((acc, term) => acc.split(term).join(''), normalizeId(id))
    return terms.some((term) => stripped.includes(term))
  })
}

/**
 * Combine the component statuses of a combo into the combo's own.
 *
 * Precedence is `contains > traces > unknown > absent`, and UNKNOWN OUTRANKING
 * ABSENT is the whole reason this is a function rather than a max().
 *
 * A combo of three known-clear foods and one nobody has data for is not clear.
 * It is a dish with an unaccounted ingredient, and reporting `absent` there
 * would manufacture a free-from claim out of a gap - the same error
 * allergenReading refuses to make for a single product, one level up.
 *
 * An empty combo is `unknown` for the same reason: nothing was checked.
 */
export const worstAllergenStatus = (statuses: AllergenStatus[]): AllergenStatus => {
  if (statuses.length === 0) return 'unknown'
  if (statuses.includes('contains')) return 'contains'
  if (statuses.includes('traces')) return 'traces'
  if (statuses.includes('unknown')) return 'unknown'
  return 'absent'
}

/**
 * Read one allergen off a product: the verdict, what decided it, the evidence.
 *
 * Pure, and deliberately separate from mapProduct: the macro mapping is about
 * arithmetic, this is about what may be claimed. Absence of a tag is NOT proof of
 * free-from, which is why `absent` is its own state and is phrased "per Open Food
 * Facts" wherever it is shown.
 *
 * The order of the four branches IS the rule from ADR 0001:
 *  1. the tag fields may say `contains`,
 *  2. the tag fields may say `traces`,
 *  3. the ingredient heuristic may RAISE it to `contains` where the tags are
 *     silent - this is the branch that catches Frosted Flakes and mozzarella,
 *  4. only a filled-in tag field may say `absent`; everything else is `unknown`.
 *
 * Step 3 sits before step 4 on purpose. The heuristic's whole job is the case
 * where the tags say nothing, and running it after `absent` would make it
 * unreachable exactly where it is needed.
 */
export const allergenReading = (
  product: OffProduct | null | undefined,
  allergen: Allergen,
): AllergenReading => {
  if (!product) return { status: 'unknown', source: 'none', matched: [] }
  const wanted = TAGS[allergen]

  if (has(product.allergens_tags, wanted)) return { status: 'contains', source: 'tags', matched: [] }
  if (has(product.traces_tags, wanted)) return { status: 'traces', source: 'tags', matched: [] }

  const matched = matchedIngredients(product, allergen)
  if (matched.length > 0) return { status: 'contains', source: 'ingredients', matched }

  // Nothing matched. That only means "likely free" if somebody has FILLED THE TAG
  // FIELDS IN. An ingredient list is no longer evidence of absence (ADR 0001):
  // both of the wrong verdicts the spike found came from exactly that rule.
  const tagged =
    (product.allergens_tags?.length ?? 0) > 0 || (product.traces_tags?.length ?? 0) > 0

  return tagged
    ? { status: 'absent', source: 'tags', matched: [] }
    : { status: 'unknown', source: 'none', matched: [] }
}

/** Nothing is known. The one literal, so three surfaces cannot write it differently. */
export const UNKNOWN_READING: AllergenReading = { status: 'unknown', source: 'none', matched: [] }

/** Both allergens' readings, with `unknown` standing in where there is no prefill. */
export const readingsOf = (
  prefill: ScanPrefill | null | undefined,
): Record<Allergen, AllergenReading> => ({
  gluten: prefill?.allergens.gluten ?? UNKNOWN_READING,
  dairy: prefill?.allergens.dairy ?? UNKNOWN_READING,
})

/** The prefill. A macro is `null` when Open Food Facts simply does not know it. */
export type ScanPrefill = {
  name: string
  /** null = unknown. NEVER 0: a zero is a claim, an empty box is an honest gap. */
  macros: Record<MacroKey, number | null>
  gramsPerServing: number
  /**
   * True when the serving weight came from the product's own serving_size.
   * False when we fell back to the 100 g basis, which the UI must say out loud
   * so the member can correct it to the real serving.
   */
  servingFromLabel: boolean
  /**
   * What Open Food Facts can say about gluten and dairy. Never a bare boolean.
   *
   * The full READING, not the bare status, because the screen words a
   * heuristic-derived `contains` more weakly than a tag-backed one, and the
   * `scans` row stores the evidence.
   */
  allergens: Record<Allergen, AllergenReading>
}

// Open Food Facts' per-100g keys, confirmed against the live API.
const PER_100G: Record<MacroKey, string> = {
  calories: 'energy-kcal_100g',
  protein: 'proteins_100g',
  carbs: 'carbohydrates_100g',
  fat: 'fat_100g',
  fiber: 'fiber_100g',
}

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** Round a derived macro to 2 dp; these are prefills a human is about to read. */
const round2 = (value: number): number => Math.round(value * 100) / 100

/**
 * Map a product onto the prefill.
 *
 * Two cases, and only two:
 *  - serving_size yields a gram weight -> that IS the serving; macros are the
 *    per-100g figures scaled to it.
 *  - it does not (volume, count, or absent) -> fall back to the 100 g BASIS:
 *    macros stay per-100g and gramsPerServing = 100.
 *
 * The 100 g basis is not an invented weight. It is a restatement of what per-100g
 * data already means ("one serving = 100 g of this"), and it keeps `macros` and
 * `gramsPerServing` describing the SAME serving - which is the only thing the
 * rest of the app requires. Entering "30 g" later gives toQty(30,'g',100) = 0.3,
 * and 0.3 x the per-100g macros is exactly right for 30 g.
 */
export const mapProduct = (product: OffProduct): ScanPrefill => {
  const nutriments = product.nutriments ?? {}
  const per100g = Object.fromEntries(
    (Object.keys(PER_100G) as MacroKey[]).map((key) => [key, num(nutriments[PER_100G[key]])]),
  ) as Record<MacroKey, number | null>

  const labelled = parseServingSize(product.serving_size)
  const gramsPerServing = labelled ?? 100
  const scale = gramsPerServing / 100

  const macros = Object.fromEntries(
    (Object.keys(PER_100G) as MacroKey[]).map((key) => {
      const value = per100g[key]
      // A missing nutriment stays MISSING. Defaulting it to 0 would let a food
      // enter the database claiming zero fibre when the truth is unknown, and
      // every day it landed on would be quietly wrong.
      return [key, value === null ? null : round2(value * scale)]
    }),
  ) as Record<MacroKey, number | null>

  return {
    name: product.product_name?.trim() ?? '',
    macros,
    gramsPerServing,
    servingFromLabel: labelled !== null,
    allergens: {
      gluten: allergenReading(product, 'gluten'),
      dairy: allergenReading(product, 'dairy'),
    },
  }
}

/**
 * Why a lookup produced nothing. THREE reasons, never one.
 *
 * `rate-limited` is separated from `miss` because they are opposite facts about
 * the world. A miss means Open Food Facts has no data for this barcode, which is
 * worth recording so a member does not re-scan the same packet in a shop. Rate
 * limited means WE NEVER ASKED, and a `scans` row claiming there is no data would
 * be a lie about a call that did not happen.
 */
export type FetchMissReason = 'miss' | 'rate-limited' | 'error'

export type FetchResult =
  /** The raw product rides along, because the `scans` row stores it verbatim. */
  | { hit: true; prefill: ScanPrefill; product: OffProduct }
  | { hit: false; reason: FetchMissReason }

/**
 * Look a barcode up. Thin on purpose: the mapping above is the tested part.
 *
 * THE TRAP: a miss returns HTTP **200** with `{"status":0}`, never a 404. So
 * `res.ok` is NOT the hit test - it would sail straight through and prefill a
 * form from an undefined product. The hit test is `status === 1`.
 *
 * Called from the cms only (ADR 0001), which is why the User-Agent is here and
 * actually gets sent.
 */
export const fetchProduct = async (
  barcode: string,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchResult> => {
  const res = await fetchImpl(
    `${OFF_ENDPOINT}/${encodeURIComponent(barcode)}.json?fields=${FIELDS}`,
    { headers: { 'User-Agent': OFF_USER_AGENT } },
  )
  // Open Food Facts allows 15 product queries a minute per IP, and every phone on
  // the house network shares one IP. 429 is the one non-ok status that means
  // something other than "broken".
  if (res.status === 429) return { hit: false, reason: 'rate-limited' }
  if (!res.ok) return { hit: false, reason: 'error' }

  const json = (await res.json()) as OffResponse
  if (json.status !== 1 || !json.product) return { hit: false, reason: 'miss' }

  return { hit: true, prefill: mapProduct(json.product), product: json.product }
}
