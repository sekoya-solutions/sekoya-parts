// What the part finder's browser component (site/home-finder.tsx) receives
// from the server: the brands with their appliance types, and its labels, so
// the browser loads no dictionary. Shared by the home page (issue #196) and
// the account page's saved appliances (issue #215).
import { isApplianceType } from "./addresses.ts";
import { applianceTypeName, type Dictionary } from "./dictionary.ts";
import type { FinderBrand, FinderLabels } from "./home-finder.tsx";

/**
 * The finder's brands, each with the appliance types it has models of, named
 * and sorted in the page's language. A brand with no model yet is left out.
 */
export function finderBrands(
  brands: { slug: string; name: string; id: number }[],
  typesByBrand: Record<number, string[]>,
  dictionary: Dictionary,
  collator: Intl.Collator,
): FinderBrand[] {
  return brands.flatMap((brand) => {
    const types = (typesByBrand[brand.id] ?? []).filter(isApplianceType);
    if (types.length === 0) return [];
    return [
      {
        slug: brand.slug,
        name: brand.name,
        types: types
          .map((value) => ({
            value,
            name: applianceTypeName(dictionary, value),
          }))
          .sort((a, b) => collator.compare(a.name, b.name)),
      },
    ];
  });
}

/** The finder's labels, with its button's own text. */
export const finderLabels = (
  dictionary: Dictionary,
  submit: string = dictionary.finderNext,
): FinderLabels => ({
  brand: dictionary.finderBrand,
  chooseBrand: dictionary.finderChooseBrand,
  noBrand: dictionary.finderNoBrand,
  type: dictionary.finderType,
  chooseType: dictionary.finderChooseType,
  model: dictionary.finderModel,
  chooseModel: dictionary.finderChooseModel,
  popular: dictionary.finderPopular,
  noModel: dictionary.finderNoMatch,
  searching: dictionary.finderSearching,
  error: dictionary.finderError,
  submit,
});
