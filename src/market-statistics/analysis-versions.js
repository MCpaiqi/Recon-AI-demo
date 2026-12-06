export const tradeAnalysisSchema = 'market-trade-analysis-v1';
export const tradeAnalysisSchemaV2 = 'market-trade-analysis-v2';

export function tradeAnalysisVersion(version) {
  if (version !== tradeAnalysisSchema && version !== tradeAnalysisSchemaV2) {
    throw new TypeError('Unsupported trade analysis validation version');
  }
  return version;
}
