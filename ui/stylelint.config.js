import useLogical from "stylelint-use-logical-spec";

const COLOR_FUNCTIONS = ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix"];
const LITERAL_DURATION = "/(?<![\\w-])\\d*\\.?\\d+m?s\\b/";
const LITERAL_EASING = "/(?<![\\w-])(?:ease|ease-in|ease-out|ease-in-out|linear)(?![\\w-])|cubic-bezier|steps\\(/";

/** @type {import("stylelint").Config} */
export default {
  plugins: [useLogical],
  rules: {
    "liberty/use-logical-spec": "always",
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": COLOR_FUNCTIONS,
    "declaration-property-value-disallowed-list": {
      "/^(?:transition|animation)(?:-timing-function)?$/": [LITERAL_EASING],
      "/^(?:transition|animation)(?:-duration|-delay)?$/": [LITERAL_DURATION],
      "/^transition(?:-property)?$/": ["/\\ball\\b/"],
      "/^(?:transform|scale)$/": ["/scale\\(\\s*0\\s*\\)/", "/^0$/"],
      "/^font(?:-family)?$/": ["/mono/i"],
    },
  },
  overrides: [
    {
      // A CV's paper is white with dark words in every theme, and prints with this file alone (server/cv/pdf.ts).
      files: ["src/styles/cv-page.css"],
      rules: { "color-no-hex": null },
    },
    {
      // The two token stylesheets hold every literal colour, duration and curve.
      files: ["src/styles/tokens.css", "src/styles/art.css"],
      rules: {
        "color-no-hex": null,
        "function-disallowed-list": null,
        "declaration-property-value-disallowed-list": null,
      },
    },
  ],
};
