import { readFileSync } from 'fs'
import { join } from 'path'

import { afterEach, describe, it, expect, vi } from 'vitest'

import {
  allergenReading,
  matchedIngredients,
  worstAllergenStatus,
  fetchProduct,
  mapProduct,
  parseServingSize,
  type OffResponse,
} from '@/lib/openFoodFacts'

// Every fixture is a response recorded from the live API.

const fixture = (barcode: string): OffResponse =>
  JSON.parse(
    readFileSync(join(__dirname, '../fixtures/openfoodfacts', `${barcode}.json`), 'utf8'),
  ) as OffResponse

const KIT = '737628064502' // serving_size "0.333 PACKAGE (52 g)"
const CRUESLY = '3168930010265' // serving_size "45 g"  <- BARE
const COKE = '5449000000996' // serving_size "1 portion (330 ml)" <- VOLUME, no fibre
const BISCUITS = '8000500310427' // serving_size "13.8 g", no fibre
const NUTELLA = '3017620422003' // allergens listed, and gluten is NOT among them
const MISS = '0000000000000' // an INVALID code: status 0, HTTP 200
// Both carry an EMPTY allergens_tags and name the allergen only in `ingredients`.
const FROSTED_FLAKES = '0041192100437' // en:malt-flavouring, no allergen tags
const MOZZARELLA = '0011150521369' // en:cultured-pasteurized-reduced-fat-milk

describe('parseServingSize', () => {
  it('takes a BARE gram figure, which phase 4\'s name parser cannot', () => {
    // Phase 4's regex is /\((\d+...)\s*g\b/ - grams inside PARENTHESES. Right for
    // a food name ("Craisins (20g)"), wrong for a serving_size. Real Open Food
    // Facts data is mostly bare, so reusing it would drop the common case.
    expect(parseServingSize('45 g')).toBe(45)
    expect(parseServingSize('30g')).toBe(30)
    expect(parseServingSize('13.8 g')).toBe(13.8)
    expect(parseServingSize('0.5g')).toBe(0.5)
    expect(parseServingSize('100 grams')).toBe(100)
  })

  it('still takes a parenthesised one', () => {
    expect(parseServingSize('0.333 PACKAGE (52 g)')).toBe(52)
    expect(parseServingSize('1 bar (40 g)')).toBe(40)
  })

  it('REFUSES a volume, which is the whole point', () => {
    // 330 ml is not 330 g. Converting it would be phase 4's fluid-ounce milk trap:
    // a wrong serving weight that silently skews every gram entry for that food
    // forever, with nothing on screen looking wrong.
    expect(parseServingSize('1 portion (330 ml)')).toBeNull()
    expect(parseServingSize('1 cup (240 ml)')).toBeNull()
    expect(parseServingSize('250ml')).toBeNull()
  })

  it('refuses a count, and an absent serving size', () => {
    expect(parseServingSize('2 cookies')).toBeNull()
    expect(parseServingSize('1 egg')).toBeNull()
    expect(parseServingSize('')).toBeNull()
    expect(parseServingSize(null)).toBeNull()
    expect(parseServingSize(undefined)).toBeNull()
  })

  it('does not read milligrams as grams', () => {
    expect(parseServingSize('500 mg')).toBeNull()
    expect(parseServingSize('500mg')).toBeNull()
  })

  // Read as its last digits, a comma decimal would still count as a parse and
  // suppress the "these are per 100 g" warning.
  it('reads a COMMA decimal, and does not mistake its fractional part for the whole', () => {
    expect(parseServingSize('15,2 g')).toBe(15.2)
    expect(parseServingSize('13,7 g')).toBe(13.7)
    expect(parseServingSize('33,3g')).toBe(33.3)
  })

  it('REFUSES a thousands separator rather than reading it as a decimal', () => {
    // "1,000 g" read as a decimal is ONE gram: a thousandfold error that would
    // count as a successful parse and suppress the 100 g warning too. A real
    // serving weight is never quoted to 3 decimal places, so a 3-digit group is a
    // thousands separator and the string is refused.
    expect(parseServingSize('1,000 g')).toBeNull()
    expect(parseServingSize('1.000 g')).toBeNull()
  })

  it('does not read kilograms as grams', () => {
    expect(parseServingSize('1,5 kg')).toBeNull()
    expect(parseServingSize('1.5kg')).toBeNull()
  })

  it('REFUSES an ambiguous thousands separator rather than half-parsing it', () => {
    // Once commas are legal decimals, "1,234.5 g" becomes genuinely ambiguous.
    // Half-parsing it (1, or 234.5) would be a wrong serving weight, which is the
    // one outcome that must never happen quietly. Refusing costs the member one
    // typed number; guessing costs them every future gram entry for that food.
    expect(parseServingSize('1,234.5 g')).toBeNull()
    expect(parseServingSize('1.234,5 g')).toBeNull()
  })

})

describe('mapProduct: a labelled gram serving', () => {
  it('scales the per-100g macros onto the label\'s own serving', () => {
    const prefill = mapProduct(fixture(KIT).product!)

    expect(prefill.gramsPerServing).toBe(52)
    expect(prefill.servingFromLabel).toBe(true)
    // 385 kcal/100g x 0.52 = 200.2
    expect(prefill.macros.calories).toBe(200.2)
    expect(prefill.macros.protein).toBe(5) // 9.62 x 0.52
    expect(prefill.name).toContain('Thai peanut')
  })

  it('handles the BARE "45 g" serving size (the case a parens-only regex drops)', () => {
    const prefill = mapProduct(fixture(CRUESLY).product!)

    expect(prefill.gramsPerServing).toBe(45)
    expect(prefill.servingFromLabel).toBe(true)
    // 462 kcal/100g x 0.45 = 207.9. If the parse had failed, this would be 462
    // and the serving 100 g - wrong numbers on a food the label described exactly.
    expect(prefill.macros.calories).toBe(207.9)
    expect(prefill.macros.fiber).toBe(4.5) // 10 x 0.45
  })
})

describe('mapProduct: the 100 g fallback', () => {
  it('a VOLUME serving size falls back to the 100 g basis, never to 330 g', () => {
    const prefill = mapProduct(fixture(COKE).product!)

    // The serving is "1 portion (330 ml)". We do NOT know what that weighs.
    expect(prefill.gramsPerServing).toBe(100)
    expect(prefill.servingFromLabel).toBe(false)
    // Macros stay per-100g, so the pair is consistent: 42 kcal per 100 g.
    expect(prefill.macros.calories).toBe(42)
  })
})

describe('mapProduct: a missing nutriment is UNKNOWN, not zero', () => {
  it('leaves fibre null when Open Food Facts does not have it', () => {
    const prefill = mapProduct(fixture(BISCUITS).product!)

    // A zero is a claim. This product's fibre is simply not in the data, and a
    // food entering the database claiming 0 g fibre would make every day it
    // landed on quietly wrong.
    expect(prefill.macros.fiber).toBeNull()

    // ...while the macros it DOES have are still mapped.
    expect(prefill.macros.calories).not.toBeNull()
  })
})

// The gluten + dairy check. The allergen fields on these fixtures were recorded
// from the live API on 2026-08-03.
//
// The thing under test is not really "does it find en:gluten". It is that FOUR
// states survive: `absent` and `unknown` must never collapse into one another,
// because a confident "gluten free" derived from an empty record is the most
// dangerous output this feature can produce.
describe('allergenReading: the verdict', () => {
  it('reads an allergen listed as an INGREDIENT as contains', () => {
    // Cruesli's allergens_tags carry en:gluten.
    expect(allergenReading(fixture(CRUESLY).product!, 'gluten').status).toBe('contains')
    // Nutella biscuits carry both.
    expect(allergenReading(fixture(BISCUITS).product!, 'gluten').status).toBe('contains')
    expect(allergenReading(fixture(BISCUITS).product!, 'dairy').status).toBe('contains')
  })

  it('reads a TRACES-only allergen as traces, never as contains', () => {
    // Cruesli lists milk under traces_tags, not allergens_tags. Reporting that as
    // "contains dairy" would be wrong in the other direction, and a member who
    // learns the check overstates will stop reading it.
    expect(allergenReading(fixture(CRUESLY).product!, 'dairy').status).toBe('traces')
  })

  it('reads a product WITH allergen data that omits the tag as absent', () => {
    // Nutella lists en:milk, en:nuts, en:soybeans and no gluten tag. There IS
    // data here, so gluten being missing from it is real evidence.
    expect(allergenReading(fixture(NUTELLA).product!, 'gluten').status).toBe('absent')
    expect(allergenReading(fixture(NUTELLA).product!, 'dairy').status).toBe('contains')

    // The peanut kit: allergens listed, neither of ours among them.
    expect(allergenReading(fixture(KIT).product!, 'gluten').status).toBe('absent')
    expect(allergenReading(fixture(KIT).product!, 'dairy').status).toBe('absent')
  })

  // ADR 0001: a filled-in ingredient list does not mean anyone filled in the tags.
  it('treats EMPTY allergen tags as unknown, whatever the ingredients say', () => {
    const coke = fixture(COKE).product!
    expect(coke.allergens_tags).toEqual([])
    expect(allergenReading(coke, 'gluten').status).toBe('unknown')
  })

  // Built by hand on purpose: the state is the absence of every field.
  it('says UNKNOWN when there is no allergen data at all', () => {
    const sparse = { product_name: 'Some local bakery loaf' }

    expect(allergenReading(sparse, 'gluten').status).toBe('unknown')
    expect(allergenReading(sparse, 'dairy').status).toBe('unknown')
  })

  it('does not mistake an empty array for evidence', () => {
    // allergens_tags: [] with nothing else is still nobody having looked.
    expect(allergenReading({ allergens_tags: [], traces_tags: [] }, 'gluten').status).toBe('unknown')
    expect(allergenReading({ ingredients: [] }, 'gluten').status).toBe('unknown')
  })

  it('catches a bare grain tag that was never rolled up to en:gluten', () => {
    // en:gluten is Open Food Facts' rollup and most products carry it. A product
    // tagged only en:wheat would otherwise report `absent`, which is the single
    // error this check must not make.
    expect(allergenReading({ allergens_tags: ['en:wheat'] }, 'gluten').status).toBe('contains')
    expect(allergenReading({ allergens_tags: ['en:barley'] }, 'gluten').status).toBe('contains')
    expect(allergenReading({ traces_tags: ['en:rye'] }, 'gluten').status).toBe('traces')
  })

  it('handles a missing product without throwing', () => {
    expect(allergenReading(null, 'gluten').status).toBe('unknown')
    expect(allergenReading(undefined, 'dairy').status).toBe('unknown')
  })

  it('rides the prefill, so the form gets it without a second call', () => {
    const prefill = mapProduct(fixture(BISCUITS).product!)
    expect(prefill.allergens.gluten.status).toBe('contains')
    expect(prefill.allergens.dairy.status).toBe('contains')
  })
})

describe('the ingredient heuristic', () => {
  it('catches Frosted Flakes, which the old rule reported as gluten absent', () => {
    // The whole reason ADR 0001 exists. allergens_tags is `[]`, and the only
    // gluten evidence in the record is `en:malt-flavouring` in `ingredients`.
    const flakes = fixture(FROSTED_FLAKES).product!
    expect(flakes.allergens_tags).toEqual([])

    const reading = allergenReading(flakes, 'gluten')
    expect(reading.status).toBe('contains')
    expect(reading.source).toBe('ingredients')
    expect(reading.matched).toContain('en:malt-flavouring')
  })

  it('catches shredded mozzarella, which the old rule reported as dairy absent', () => {
    const mozzarella = fixture(MOZZARELLA).product!
    expect(mozzarella.allergens_tags).toEqual([])

    const reading = allergenReading(mozzarella, 'dairy')
    expect(reading.status).toBe('contains')
    expect(reading.source).toBe('ingredients')
    expect(reading.matched).toContain('en:cultured-pasteurized-reduced-fat-milk')
  })

  it('reads an id with a capital and a space, which real ids have', () => {
    // Frosted Flakes carries `en:Milled corn`, capital and space included, so a
    // case-sensitive match would miss ids of that shape entirely.
    expect(matchedIngredients({ ingredients: [{ id: 'en:Wheat Flour' }] }, 'gluten')).toEqual([
      'en:Wheat Flour',
    ])
  })

  it('never LOWERS a verdict, only raises one', () => {
    // Tags say traces, ingredients say nothing. The traces reading survives.
    const product = { traces_tags: ['en:milk'], ingredients: [{ id: 'en:sugar' }] }
    expect(allergenReading(product, 'dairy').status).toBe('traces')

    // Tags say contains. The heuristic cannot soften it either.
    expect(allergenReading({ allergens_tags: ['en:gluten'], ingredients: [] }, 'gluten').status).toBe(
      'contains',
    )
  })

  it('never produces TRACES, which only a tag field can say', () => {
    const reading = allergenReading({ ingredients: [{ id: 'en:wheat-flour' }] }, 'gluten')
    expect(reading.status).toBe('contains')
  })

  it('walks NESTED ingredients, where a compound one hides its allergen', () => {
    // "Chocolate chips" is where the milk actually is, and it is a child.
    const product = {
      ingredients: [{ id: 'en:chocolate-chips', ingredients: [{ id: 'en:whole-milk-powder' }] }],
    }
    expect(allergenReading(product, 'dairy').matched).toEqual(['en:whole-milk-powder'])
  })

  // The deny list, term by term. Each of these matches a term above and is NOT
  // the allergen, so without the deny list every one is a wrong warning.
  it('does not read maltodextrin as gluten', () => {
    expect(allergenReading({ ingredients: [{ id: 'en:maltodextrin' }] }, 'gluten').status).toBe(
      'unknown',
    )
  })

  it('does not read buckwheat as gluten', () => {
    expect(allergenReading({ ingredients: [{ id: 'en:buckwheat-flour' }] }, 'gluten').status).toBe(
      'unknown',
    )
  })

  it('denies a term however the id spells it, hyphen or space or capital', () => {
    // The deny list is written one way, and real ids are not. Fixture
    // 0041192100437 carries `en:Milled corn`, so an id such as `en:Coconut milk`
    // is a real shape: without one spelling it would dodge the deny list and
    // report dairy off the very term the list exists to suppress.
    expect(allergenReading({ ingredients: [{ id: 'en:Coconut milk' }] }, 'dairy').status).toBe(
      'unknown',
    )
    expect(allergenReading({ ingredients: [{ id: 'en:Maltodextrin' }] }, 'gluten').status).toBe(
      'unknown',
    )
  })

  // "goat-milk" contains "oat-milk". With other tags filled in and milk missing
  // from them, stripping it read as dairy `absent`. The names are from Open Food
  // Facts' ingredient taxonomy.
  it.each([
    'en:goat-milk',
    'en:whole-goat-milk',
    'en:pasteurised-goat-milk',
    'en:sheep-and-goat-milk',
    'en:Goat milk powder',
  ])('reads %s as dairy, though its name ends in a plant milk', (id) => {
    const product = { allergens_tags: ['en:soybeans'], ingredients: [{ id }] }
    expect(allergenReading(product, 'dairy').status).toBe('contains')
  })

  it.each(['en:licorice-milk-chocolate', 'en:almond-butterscotch', 'en:cashew-butterfat'])(
    'reads %s as dairy, because a deny term is a whole word and not part of one',
    (id) => {
      const product = { allergens_tags: ['en:soybeans'], ingredients: [{ id }] }
      expect(allergenReading(product, 'dairy').status).toBe('contains')
    },
  )

  // Either milk chocolate with almonds or chocolate made with almond milk. The id
  // cannot say which, so it takes the reading that costs a look at the packet.
  it('reads almond milk chocolate as dairy, because it may be milk chocolate', () => {
    const product = {
      allergens_tags: ['en:nuts'],
      ingredients: [{ id: 'en:almond-milk-chocolate' }],
    }
    expect(allergenReading(product, 'dairy').status).toBe('contains')
  })

  it.each([
    'en:coconut-milk',
    'en:coconut-milk-drink',
    'en:almond-milk',
    'en:soy-milk',
    'en:soya-milk',
    'en:oat-milk',
    'en:organic-oat-milk-powder',
    'en:rice-milk',
    'en:cashew-milk',
    'en:coconut-cream',
    'en:peanut-butter',
    'en:almond-butters',
    'en:cashew-nut-butter',
    'en:macadamia-nut-butter',
    'en:hazelnut-butter',
    'en:walnut-butter',
    'en:coconut-butter',
    'en:apple-butter',
    'en:pure-cocoa-butter-chocolate',
    'en:shea-butter',
    'en:sunflower-butter',
    'en:butternut-squash',
    'en:cream-of-tartar',
  ])('does not read %s as dairy', (id) => {
    expect(matchedIngredients({ ingredients: [{ id }] }, 'dairy')).toEqual([])
  })

  it.each([
    'en:corn-maltodextrin',
    'en:maltodextrins',
    'en:maltodextrine',
    'en:maltitol-syrup',
    'en:malic-acid',
    'en:sprouted-buckwheat',
  ])('does not read %s as gluten', (id) => {
    expect(matchedIngredients({ ingredients: [{ id }] }, 'gluten')).toEqual([])
  })

  it('strips a deny term rather than skipping the whole ingredient', () => {
    // The reason deny is a STRIP and not a skip. Skipping this id would lose a
    // real dairy reading to a term that was only there to suppress `butter`.
    expect(
      allergenReading({ ingredients: [{ id: 'en:peanut-butter-and-milk' }] }, 'dairy').status,
    ).toBe('contains')
  })

  it('does not fire on oats, because oats are a contamination question', () => {
    // Oats carry no gluten themselves. Warning on every granola is the volume of
    // over-warning that teaches a member to skim the line that matters.
    expect(allergenReading({ ingredients: [{ id: 'en:rolled-oats' }] }, 'gluten').status).toBe(
      'unknown',
    )
  })

  // The known false positive ADR 0001 ACCEPTS, pinned so a later session sees it
  // was a decision. Excluding flavour terms would give back the Frosted Flakes
  // catch to remove this one over-warning, and the costs are not symmetric.
  it('over-warns on an artificial cheese flavour, and that is the accepted trade', () => {
    expect(
      allergenReading({ ingredients: [{ id: 'en:artificial-cheese-butter-flavor' }] }, 'dairy')
        .status,
    ).toBe('contains')
  })

  it('names its source, so the screen can word it more weakly than a tag', () => {
    expect(allergenReading({ allergens_tags: ['en:milk'] }, 'dairy').source).toBe('tags')
    expect(allergenReading({ ingredients: [{ id: 'en:milk' }] }, 'dairy').source).toBe('ingredients')
    expect(allergenReading({}, 'dairy').source).toBe('none')
  })
})

// A combo's status, rolled up from its components.
//
// The ordering under test is UNKNOWN OUTRANKING ABSENT. Everything else here is
// obvious; that one is the reason the function exists.
describe('worstAllergenStatus', () => {
  it('takes the worst state present', () => {
    expect(worstAllergenStatus(['absent', 'contains', 'traces'])).toBe('contains')
    expect(worstAllergenStatus(['absent', 'traces', 'absent'])).toBe('traces')
    expect(worstAllergenStatus(['absent', 'absent'])).toBe('absent')
  })

  it('a single UNACCOUNTED component makes the whole combo unknown', () => {
    // Three known-clear foods and one nobody has data for is not a clear dish.
    // Reporting `absent` would manufacture a free-from claim out of a gap, which
    // is exactly what allergenReading refuses to do one level down.
    expect(worstAllergenStatus(['absent', 'absent', 'absent', 'unknown'])).toBe('unknown')
    expect(worstAllergenStatus(['absent', 'unknown'])).not.toBe('absent')
  })

  it('but a real reading still outranks the gap', () => {
    // `unknown` beating `absent` must not turn into `unknown` beating
    // everything: a combo with a known gluten component contains gluten, and
    // the missing data on some other component does not soften that.
    expect(worstAllergenStatus(['unknown', 'contains'])).toBe('contains')
    expect(worstAllergenStatus(['unknown', 'traces'])).toBe('traces')
  })

  it('an empty combo is unknown, not absent', () => {
    // Nothing was checked. "No components" is not evidence of anything.
    expect(worstAllergenStatus([])).toBe('unknown')
  })
})

describe('fetchProduct', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const respondWith = (body: unknown, status = 200): typeof fetch =>
    (async () =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
      }) as unknown as Response) as unknown as typeof fetch

  it('treats status:0 as a MISS even though the response is 200 OK', async () => {
    // An invalid code answers this way. `if (!res.ok)` would sail straight past
    // it and try to map an undefined product.
    const result = await fetchProduct('0000000000000', respondWith(fixture(MISS)))
    expect(result.hit).toBe(false)
    if (!result.hit) expect(result.reason).toBe('miss')
  })

  it('treats a 404 with status:0 as a MISS, which is how an unknown product answers', async () => {
    // The body Open Food Facts' server writes for a product it does not have
    // (`display_product_api` in its `lib/ProductOpener/Display.pm`).
    const body = { code: '123', status: 0, status_verbose: 'product not found' }
    const result = await fetchProduct('123', respondWith(body, 404))
    expect(result).toEqual({ hit: false, reason: 'miss' })
  })

  it('treats a 404 that is not that answer as an error, because nobody looked', async () => {
    const unasked = { hit: false, reason: 'error', status: 404 }
    expect(await fetchProduct('123', respondWith({}, 404))).toEqual(unasked)

    const html = (async () =>
      new Response('<h1>Not found</h1>', { status: 404 })) as unknown as typeof fetch
    expect(await fetchProduct('123', html)).toEqual(unasked)
  })

  it('gives up after ten seconds when Open Food Facts never answers', async () => {
    let waited: number | undefined
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      waited = ms
      return AbortSignal.abort(new DOMException('timed out', 'TimeoutError'))
    })
    const silent = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) reject(init.signal.reason)
      })) as unknown as typeof fetch

    await expect(fetchProduct('123', silent)).rejects.toThrow('timed out')
    expect(waited).toBe(10_000)
  })

  it('maps a real hit, and hands back the raw product too', async () => {
    const result = await fetchProduct(CRUESLY, respondWith(fixture(CRUESLY)))
    expect(result.hit).toBe(true)
    // The raw product is what the `scans` row stores. Re-deriving it on read
    // would let a later change to mapProduct silently rewrite history.
    if (result.hit) {
      expect(result.prefill.gramsPerServing).toBe(45)
      expect(result.product.allergens_tags).toContain('en:gluten')
    }
  })

  it('distinguishes RATE LIMITED from a miss, because they are opposite facts', async () => {
    // Open Food Facts allows 15 product queries a minute per IP. A row claiming
    // "no data" for a call that never happened would be a lie, and the member
    // would learn it in a shop.
    const result = await fetchProduct('123', respondWith({}, 429))
    expect(result.hit).toBe(false)
    if (!result.hit) expect(result.reason).toBe('rate-limited')
  })

  it('treats any other failure as an error, not as a miss', async () => {
    const result = await fetchProduct('123', respondWith({ status: 0 }, 500))
    expect(result.hit).toBe(false)
    if (!result.hit) expect(result.reason).toBe('error')
  })

  it('identifies the app to Open Food Facts, which only a server can do', async () => {
    let sent: Record<string, string> | undefined
    const spy = (async (_url: string, init?: RequestInit) => {
      sent = init?.headers as Record<string, string>
      return { ok: true, status: 200, json: async () => fixture(MISS) } as unknown as Response
    }) as unknown as typeof fetch

    await fetchProduct('123', spy)
    expect(sent?.['User-Agent']).toBe('Wellness/1.0 (self-hosted household meal planner)')
  })

  it('asks for the STRUCTURED ingredients, not the free text', async () => {
    let url = ''
    const spy = (async (requested: string) => {
      url = requested
      return { ok: true, status: 200, json: async () => fixture(MISS) } as unknown as Response
    }) as unknown as typeof fetch

    await fetchProduct('123', spy)
    // The heuristic matches ingredient IDS. Matching the prose is what read
    // maltodextrin as gluten, so the free text is not even requested.
    expect(url).toContain('ingredients')
    expect(url).not.toContain('ingredients_text')
  })
})
