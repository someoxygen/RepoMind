/** Architecture rules checked in CI (complements eslint-plugin-boundaries). */
const entryPointOnly = (layer) => [
  {
    name: `${layer}-entry-point-from-outside`,
    severity: "error",
    comment: `Code outside src/${layer} may import a ${layer} folder only through its index.ts.`,
    from: { pathNot: `^src/${layer}/` },
    to: { path: `^src/${layer}/[^/]+/.+`, pathNot: `^src/${layer}/[^/]+/index\\.ts$` },
  },
  {
    name: `${layer}-entry-point-between-folders`,
    severity: "error",
    comment: `src/${layer}/A may import src/${layer}/B only through B's index.ts.`,
    from: { path: `^src/${layer}/([^/]+)/` },
    to: { path: `^src/${layer}/[^/]+/.+`, pathNot: [`^src/${layer}/$1/`, `^src/${layer}/[^/]+/index\\.ts$`] },
  },
];

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies are forbidden (spec §3).",
      from: {},
      to: { circular: true },
    },
    ...entryPointOnly("modules"),
    ...entryPointOnly("infrastructure"),
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "\\.next" },
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "require", "node", "default"] },
  },
};
