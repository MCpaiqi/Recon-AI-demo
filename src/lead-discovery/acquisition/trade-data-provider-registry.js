export class TradeDataProviderRegistry {
  constructor(providers = []) {
    this.providers = new Map();
    for (const provider of providers) this.register(provider);
  }

  register(provider) {
    const name = String(provider?.name || provider?.metadata?.provider || '').trim();
    if (!name || (!provider?.searchImporters && !provider?.findImporters)) {
      throw new Error('A named Trade Data Provider with searchImporters() is required');
    }
    if (this.providers.has(name)) throw new Error(`Trade Data Provider already registered: ${name}`);
    this.providers.set(name, provider);
    return provider;
  }

  get(name) {
    return this.providers.get(String(name || '').trim()) || null;
  }

  list() {
    return [...this.providers.values()];
  }
}
