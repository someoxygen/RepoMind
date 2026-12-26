import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import boundaries from "eslint-plugin-boundaries";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "node_modules/**", "drizzle/**", "playwright-report/**", "test-results/**", "next-env.d.ts", "docs/**"]),
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { boundaries },
    settings: {
      "import/resolver": { typescript: { alwaysTryTypes: true } },
      "boundaries/include": ["src/**/*"],
      "boundaries/elements": [
        { type: "module", pattern: "src/modules/*", capture: ["name"] },
        { type: "infrastructure", pattern: "src/infrastructure/*", capture: ["name"] },
        { type: "app", pattern: "src/app" },
        { type: "components", pattern: "src/components" },
        { type: "contracts", pattern: "src/contracts" },
        { type: "i18n", pattern: "src/i18n" },
        { type: "worker", pattern: "src/worker" },
      ],
    },
    rules: {
      // Policies are evaluated in order; the last matching policy wins.
      // Imports inside the same element are not checked (checkInternals: false).
      "boundaries/dependencies": [
        "error",
        {
          default: "allow",
          policies: [
            // Modules and infrastructure folders are used only through their index.ts ...
            { disallow: { to: { element: { type: ["module", "infrastructure"] } } } },
            { allow: { to: { element: { type: ["module", "infrastructure"], fileInternalPath: "index.ts" } } } },
            // ... and layering: contracts are pure; modules and infrastructure never reach into the UI.
            {
              from: { element: { type: "contracts" } },
              disallow: { to: { element: { type: ["module", "infrastructure", "app", "components", "worker"] } } },
            },
            {
              from: { element: { type: ["module", "infrastructure"] } },
              disallow: { to: { element: { type: ["app", "components", "worker", "i18n"] } } },
            },
            {
              from: { element: { type: "components" } },
              disallow: { to: { element: { type: ["infrastructure", "worker"] } } },
            },
          ],
        },
      ],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": ["error", { allow: ["error"] }],
    },
  },
  {
    // CLI entry points may print results.
    files: ["scripts/**/*.ts"],
    rules: { "no-console": "off" },
  },
]);
