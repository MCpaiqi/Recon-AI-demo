export const localizedMarketRecipeVersion = 'market-report-v11';
export const idReferenceMarketRecipeVersion = 'market-report-v12';
export const sourceScopedMarketRecipeVersion = 'market-report-v13';
export const marketAttributionRecipeVersion = 'market-report-v14';

export function usesSourceScopedMarketRules(recipeVersion) {
  return recipeVersion === sourceScopedMarketRecipeVersion || recipeVersion === marketAttributionRecipeVersion;
}

export function usesLocalizedMarketRules(recipeVersion) {
  return recipeVersion === localizedMarketRecipeVersion || recipeVersion === idReferenceMarketRecipeVersion
    || usesSourceScopedMarketRules(recipeVersion);
}
