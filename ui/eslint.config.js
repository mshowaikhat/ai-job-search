import tseslint from "typescript-eslint";

const MOTION_PROPS = "/^(?:initial|animate|exit|transition|whileHover|whileTap|whileFocus|whileDrag|whileInView)$/";

export const RESTRICTED = [
  {
    selector:
      "JSXOpeningElement[name.name=/^[bB]utton$/]:not(:has(JSXAttribute[name.name='onClick'])):not(:has(JSXAttribute[name.name='type'][value.value='submit']))",
    message: "Every <button> needs an onClick, or type=\"submit\" inside a form with onSubmit, so no dead buttons ship.",
  },
  {
    selector: "JSXOpeningElement[name.name='form']:not(:has(JSXAttribute[name.name='onSubmit']))",
    message: "Every <form> needs an onSubmit, so its submit button does something.",
  },
  {
    selector: "JSXText[value=/[A-Za-z\\u0600-\\u06FF]/]",
    message: "UI text goes in src/messages/en.ts and ar.ts, so both languages have it.",
  },
  {
    selector: "CallExpression[callee.property.name=/^toLocale/]",
    message: "Format numbers and dates with src/lib/format.ts, so Arabic keeps Western digits and the Gregorian calendar.",
  },
  {
    selector: "MemberExpression[object.name='Intl']",
    message: "Only src/lib/format.ts may use Intl; import its helpers instead.",
  },
  {
    selector: "JSXAttribute[name.name='style'] Property[key.name=/^(?:left|right|marginLeft|marginRight|paddingLeft|paddingRight|borderLeft\\w*|borderRight\\w*|scrollMarginLeft|scrollMarginRight)$/]",
    message: "Use logical properties (insetInlineStart, marginInlineEnd, ...), never left/right.",
  },
  {
    selector: "JSXAttribute[name.name='style'] Property[key.name=/^(?:textAlign|float|clear)$/][value.value=/^(?:left|right)$/]",
    message: "Use start/end (or inline-start/inline-end), never left/right.",
  },
  {
    selector: `JSXAttribute[name.name=${MOTION_PROPS}] Property[key.name='ease'][value.value=/^(?:easeIn|linear)$/]`,
    message: "No ease-in or linear motion; use the DESIGN motion tokens.",
  },
  {
    selector: `JSXAttribute[name.name=${MOTION_PROPS}] Property[key.name='ease'] > ArrayExpression`,
    message: "No inline cubic-bezier; use the DESIGN motion tokens.",
  },
  {
    selector: `JSXAttribute[name.name=${MOTION_PROPS}] Property[key.name=/^(?:duration|delay|stiffness|damping|bounce)$/] > Literal`,
    message: "No literal motion timing; use the DESIGN motion tokens.",
  },
  {
    selector: `JSXAttribute[name.name=${MOTION_PROPS}] Property[key.name=/^scale[XY]?$/] > Literal[value=0]`,
    message: "Never scale from 0; enter from scale 0.96 with opacity 0.",
  },
];

export default [
  // src/components/liquid-glass/ is a verbatim copy of Liquid Glass UI (MIT); its rules say never edit it.
  { ignores: ["dist/**", "node_modules/**", ".shots/**", "test/fixtures/**", "src/components/liquid-glass/**"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { "no-restricted-syntax": ["error", ...RESTRICTED] },
  },
  {
    files: ["src/lib/format.ts"],
    rules: { "no-restricted-syntax": "off" },
  },
];
