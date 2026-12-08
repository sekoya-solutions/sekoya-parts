// A product's price as visitors see it (issue #151): the current price, and
// during a sale the former price struck through and the discount badge. In a
// card, the price's line (.card-price) holds them: the current price is a
// <span>, the former price an <s> and the badge a <mark>. Since issue #215,
// the line ends with the slot of the check mark that says the product fits
// one of a signed-in customer's saved appliances, another <span>, marked
// data-fit-mark, which the tests that read the price leave out.
import type { Locale } from "../cms/locales.ts";
import { CardAddToCart } from "./add-to-cart.tsx";
import { getDictionary } from "./dictionary.ts";
import { discountLabel } from "./merchandising.ts";
import { ProductCardImage } from "./picture.tsx";
import { formatPrice, type ProductRoute } from "./product.tsx";
import { FitMark, FitMarkIcon } from "./saved-fit-view.tsx";

/** The price shown at a moment: current, and former during a sale. */
export type ShownPrice = { cents: number; formerCents: number | null };

/** The current price, then during a sale the former price and the badge. */
export function Price({
  price,
  locale,
}: {
  price: ShownPrice;
  locale: Locale;
}) {
  const { cents, formerCents } = price;
  return (
    <>
      <span>{formatPrice(cents, locale)}</span>
      {formerCents !== null && (
        <>
          {" "}
          <s>
            <span className="sr-only">
              {getDictionary(locale).formerPrice}{" "}
            </span>
            {formatPrice(formerCents, locale)}
          </s>{" "}
          <mark>{discountLabel(locale, cents, formerCents)}</mark>
        </>
      )}
    </>
  );
}

/**
 * A product card: image, name, price and "Add to cart" (issue #168), as in
 * every product list. The card does not know the product's stock, which has
 * its own cache tag: the cart route refuses an out-of-stock product.
 */
export function ProductCard({
  route,
  price,
  locale,
  index,
  lazy,
  plainPost,
  fits,
}: {
  route: ProductRoute;
  price: ShownPrice;
  locale: Locale;
  index: number;
  lazy?: boolean;
  /** See CardAddToCart. */
  plainPost?: boolean;
  /**
   * Whether the product fits one of the signed-in customer's appliances,
   * known by a page that reads the request; left out, the browser asks.
   */
  fits?: boolean;
}) {
  const label = getDictionary(locale).fitsMine;
  return (
    <li>
      <ProductCardImage
        route={route}
        locale={locale}
        index={index}
        lazy={lazy}
      />
      <a href={route.paths[locale]}>{route.names[locale]}</a>{" "}
      <p className="card-price">
        <Price price={price} locale={locale} />
        {fits === undefined ? (
          <FitMark id={route.id} label={label} />
        ) : (
          <span className="fit-mark" data-fit-mark={fits ? "fits" : ""}>
            {fits && <FitMarkIcon label={label} />}
          </span>
        )}
      </p>
      <CardAddToCart
        id={route.id}
        name={route.names[locale]}
        locale={locale}
        plainPost={plainPost}
      />
    </li>
  );
}
