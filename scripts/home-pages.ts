// The French and Spanish home pages, /fr and /es: index.html with the lines
// that search engines and link previews read in that language. They are written
// at build time (vite.config.ts), so the home page is a plain file in every
// language and no visit to it needs the Worker. The app itself is the same
// (src/i18n.ts reads the language from the address).

interface HomeText {
  locale: string;
  title: string;
  description: string;
  /** The line under the title in a link preview. */
  preview: string;
  imageAlt: string;
}

// Keep these in step with the English lines in index.html, and the titles with
// page.home in src/locales/*.json.
export const HOME_TEXT: Record<string, HomeText> = {
  fr: {
    locale: "fr_FR",
    title: "Terra Tempora · 5000 ans d’histoire du monde sur un globe",
    description:
      "Revivez 5000 ans d’histoire du monde sur un globe interactif : les frontières de plus de 1 500 civilisations de 3400 av. J.-C. à nos jours, les événements clés et 141 tournants. Gratuit, sans pub.",
    preview:
      "Les frontières de plus de 1 500 civilisations de 3400 av. J.-C. à nos jours, les événements clés et un voyage à travers 141 tournants de l’histoire, sur un globe interactif. Gratuit, sans pub ni cookies.",
    imageAlt:
      "Terra Tempora : un globe où l’Empire mongol est dessiné en orange, et les mots 5 000 ans d’histoire du monde sur un seul globe.",
  },
  es: {
    locale: "es_ES",
    title: "Terra Tempora · 5000 años de historia mundial en un globo",
    description:
      "Recorre 5000 años de historia mundial en un globo interactivo: las fronteras de más de 1500 civilizaciones desde el 3400 a. C. hasta hoy, acontecimientos clave y 141 momentos decisivos. Gratis, sin anuncios.",
    preview:
      "Las fronteras de más de 1500 civilizaciones desde el 3400 a. C. hasta hoy, acontecimientos clave y un viaje por 141 momentos decisivos de la historia, en un globo interactivo. Gratis, sin anuncios ni cookies.",
    imageAlt:
      "Terra Tempora: un globo con el Imperio mongol dibujado en naranja y las palabras 5000 años de historia mundial en un solo globo.",
  },
};

/** index.html in this language. Throws when a line to change is missing, so the build fails rather than publish a half-translated page. */
export function homePage(html: string, lang: string): string {
  const text = HOME_TEXT[lang];
  const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const swap = (find: RegExp, value: string) => {
    if (html.match(new RegExp(find, "g"))?.length !== 1) throw new Error(`index.html: expected one match for ${find} (scripts/home-pages.ts)`);
    html = html.replace(find, (_, before: string, after: string) => before + escape(value) + after);
  };
  const meta = (name: string, value: string) => swap(new RegExp(`(<meta (?:name|property)="${name}" content=")[^"]*(")`), value);
  const address = `https://terra-tempora.com/${lang}`;
  swap(/(<html lang=")en(")/, lang);
  swap(/(<title>)[^<]*(<\/title>)/, text.title);
  swap(/(<link rel="canonical" href=")[^"]*(")/, address);
  // The other two languages: English takes the place of this one. Before
  // og:locale itself changes, so only the alternate matches.
  swap(new RegExp(`(<meta property="og:locale:alternate" content=")${text.locale}(")`), "en_US");
  meta("description", text.description);
  meta("og:url", address);
  meta("og:title", text.title);
  meta("og:description", text.preview);
  meta("og:image", `https://terra-tempora.com/social/og-${lang}.jpg`);
  meta("og:image:alt", text.imageAlt);
  meta("og:locale", text.locale);
  return html;
}
