/* The display face of the «Витрина» layer: Exo 2 with the italic variable
   face, restricted to cyrillic, latin and latin-ext subsets (omitting
   vietnamese and cyrillic-ext). Loaded lazily by HomeView (via useHomeWeek)
   and by the dev galleries. */
import './showcase.css';
import cyrillicNormal from '@fontsource-variable/exo-2/files/exo-2-cyrillic-wght-normal.woff2';
import cyrillicItalic from '@fontsource-variable/exo-2/files/exo-2-cyrillic-wght-italic.woff2';
import latinExtNormal from '@fontsource-variable/exo-2/files/exo-2-latin-ext-wght-normal.woff2';
import latinExtItalic from '@fontsource-variable/exo-2/files/exo-2-latin-ext-wght-italic.woff2';
import latinNormal from '@fontsource-variable/exo-2/files/exo-2-latin-wght-normal.woff2';
import latinItalic from '@fontsource-variable/exo-2/files/exo-2-latin-wght-italic.woff2';

const CYRILLIC_RANGE = 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116';
const LATIN_EXT_RANGE =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
const LATIN_RANGE =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';

const STYLE_ID = 'sportsdesk-showcase-fonts';

function face(style: 'normal' | 'italic', url: string, unicodeRange: string): string {
  return `@font-face{font-family:'Exo 2 Variable';font-style:${style};font-display:swap;font-weight:100 900;src:url(${JSON.stringify(url)}) format('woff2-variations');unicode-range:${unicodeRange};}`;
}

if (typeof document !== 'undefined' && !document.getElementById(STYLE_ID)) {
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = [
    face('normal', cyrillicNormal, CYRILLIC_RANGE),
    face('italic', cyrillicItalic, CYRILLIC_RANGE),
    face('normal', latinExtNormal, LATIN_EXT_RANGE),
    face('italic', latinExtItalic, LATIN_EXT_RANGE),
    face('normal', latinNormal, LATIN_RANGE),
    face('italic', latinItalic, LATIN_RANGE),
  ].join('');
  document.head.appendChild(style);
}
