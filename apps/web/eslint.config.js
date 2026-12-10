import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";
import requireDisableReason from "./eslint/require-disable-reason.js";

/**
 * Hooks only. This config does not turn on stylistic rules: the point is stale effect
 * dependencies, invalid hook calls, unused `eslint-disable` directives, and a reason on
 * every disable that remains.
 */
export default [
  {
    files: ["**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
      rr: { rules: { "require-disable-reason": requireDisableReason } },
    },
    languageOptions: {
      parser: tsParser,
      ecmaVersion: "latest",
      sourceType: "module",
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      reportUnusedDisableDirectives: "error",
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "error",
      "rr/require-disable-reason": "error",
    },
  },
];
