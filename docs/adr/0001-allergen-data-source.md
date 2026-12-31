# Open Food Facts is the allergen data source, and the cms proxies the call

Status: accepted, 2026-09-11. Settles the spike in #30, which gates the scanner slices in #25.

## Decision

1. **Open Food Facts stays the only data source.** No fallback source ships.
2. **The cms proxies the lookup.** Decision D3, "the phone calls Open Food Facts directly so no barcode touches our cms", is withdrawn.
3. **`allergenStatus` changes shape.** Only `allergens_tags` and `traces_tags` may produce `absent`. An ingredient heuristic may only ever raise a verdict to `contains`. Everything else is `unknown`.
4. **The scan history prunes nothing**, deliberately.

Whatever this changes, it changes behind `fetchProduct` in `apps/cms/src/lib/openFoodFacts.ts`, which remains the single seam.

## Why no other source ships

Every candidate in #30 was checked against its live API on 2026-09-11.

**USDA FoodData Central cannot answer the allergen question.** It has no structured allergen field, only a free text `ingredients` string. Across 511 branded ingredient strings sampled from 18 grocery aisles, exactly 3 carry a real FDA allergen declaration, which is 0.6 percent. The word "CONTAINS" appears in 145 more, but as the filler phrase "contains 2% or less of", so a parser keyed on that word is a false positive machine. Gluten is worse still: the declarable allergen is wheat, while barley, rye and malt are not declarable, and 180 of those 511 strings name barley, rye, malt or oats with no wheat declaration at all. Every one of them would read as gluten absent and be wrong. USDA remains a reasonable source for macros, and nothing here rules that out later.

**The commercial sources are all keyed, and none is usable.** Nutritionix, Spoonacular, Edamam and FatSecret each return HTTP 401 without credentials. Nutritionix was the only one with structured per allergen fields, including `allergen_contains_gluten` as distinct from wheat, which is exactly the gap USDA leaves. It is not licensed for personal projects, so it is closed. Spoonacular and Edamam expose derived free-from claims, `gluten_free` in `badges` and `healthLabels` respectively, which #30 rules out on principle: using them would launder a third party free-from claim through our own UI. FatSecret puts the UPC barcode database in its paid Premier tier.

**Open Food Facts is good enough to be the only source.** Over a 200 product sample of US branded groceries, drawn from USDA across 20 aisles so the sample is not selected in Open Food Facts' favour, it answered 178, which is 89 percent. It is also the only candidate with a `traces_tags` field, and that field is what makes the fourth state possible at all.

## The real finding: the defect is ours, not the data source's

The spike was chartered to find a better data source. It found instead that the weak link is our own rule.

`allergenStatus` currently returns `absent` when a product has any `ingredients_text` at all, even with zero allergen tags. In the sample, 38 of the 178 hits fall in that group. Two are demonstrably wrong: "Frosted Flakes" reports gluten absent while its ingredients list `en:malt-flavouring`, and "Mozzarella shredded cheese" reports dairy absent while its ingredients list `en:cultured-pasteurized-reduced-fat-milk`. A wrong free-from claim is the one failure the four state model exists to prevent, so this rule goes.

## The ingredient heuristic, and why it is called a heuristic

Deriving `contains` from the structured `ingredients[]` array recovers both wrong verdicts. Two more principled ways of doing it were tried first, and both failed.

- Open Food Facts ships an `allergens` property on its own ingredient taxonomy. It is sparse: 74 of 6,455 entries carry it, only 24 map to gluten and 8 to milk, and `en:milk` itself is not among them. It caught neither case.
- Walking the taxonomy parent hierarchy also caught neither. `en:malt-flavouring` has one parent, `en:flavouring`, so the walk never reaches barley. `en:cultured-pasteurized-reduced-fat-milk` is not in the taxonomy at all, and 16 percent of the ingredient ids seen were likewise absent from it.

What caught both was a substring match on the ingredient id, with a deny list. That is crude, and calling it a derivation would overstate it. It is a heuristic, and naming it honestly is what justifies the asymmetry: a rule that misses this much may raise a verdict to `contains`, and may never lower one to `absent`.

The deny list is load bearing and not optional. `en:maltodextrin` is gluten free and matches "malt". `en:coconut-milk` and `en:peanut-butter` are not dairy. An earlier pass of this spike used a regex over the free text `ingredients_text` instead of the ids, reported five wrong verdicts, and three of those five were maltodextrin. Matching ids rather than prose is what made the difference.

## The heuristic was measured for false positives, and it holds

The 121 products in the sample that carry Open Food Facts' own allergen tags are a ground truth to test the heuristic against. Running it over all 121 and comparing it with the tag gives 97 percent agreement for gluten and 97 percent for dairy.

The four disagreements are the interesting part, and three of them are the heuristic being right where the tag is silent. "Cookies" listing `en:wheat-flour-vegetable-shortening` and "Bread" listing `en:freshly-milled-whole-wheat-flavor` both genuinely contain wheat. "Flour Tortillas" listing `en:butter-buds` genuinely contains milk, because Butter Buds is made from butter. Only "Crackers" listing `en:artificial-cheese-butter-flavor` looks like a true false positive, and an artificial cheese flavour is usually dairy free.

That single case sits in direct tension with the win. `en:malt-flavouring` is what catches Frosted Flakes, so excluding every flavour term would give back the one real gluten catch to remove one dairy over warning. The tension resolves on cost, not on accuracy. A false `contains` costs the member one look at the packet. A false `absent` costs them a reaction. The costs are asymmetric, so the tolerance is asymmetric too, and flavour terms stay in scope.

The heuristic also only ever fires where the tags are silent, because `allergens_tags` and `traces_tags` are checked first. It can add a warning. It can never remove one.

## Consequences

- **A scan now needs the cms.** Today a scan works while the cms is down; after this it does not. In exchange the key stays secret if a keyed source is ever added, responses can be cached, and the app can finally send a real `User-Agent`, which a browser forbids and which Open Food Facts asks callers to set.
- **The privacy cost is smaller than #30 assumed.** Slice one, #31, already stores the scanned barcode in the cms `scans` collection. D3 does not survive slice one in any case.
- **Open Food Facts limits product queries to 15 per minute per IP.** Every phone on the house network shares one IP today, so the proxy's cache is a real protection, not a nicety.
- **The screen says "we cannot say" more often.** That is the point.
- **No pruning in slice one.** Two members scanning boxes produce a small table, and the decision is recorded here so a later reader knows it was a decision and not an oversight.

## What this contradicts

The comment at `apps/cms/src/lib/openFoodFacts.ts:19` states D3 as settled and is now wrong. It is updated to point here.
