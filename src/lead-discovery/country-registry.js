import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCountryPlugin } from './country-plugin.js';
import { createHsRepository } from './hs/hs-repository.js';

const countriesDirectory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'countries');

export async function createCountryRegistry(directory = countriesDirectory, options = {}) {
  const hsRepository = options.hsRepository || await createHsRepository({ countriesDirectory: directory });
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const plugins = new Map();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const configPath = path.join(directory, entry.name, 'config.json');
    try {
      const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
      const country = String(config.country || '').toUpperCase();
      const hsRecords = hsRepository.getCountryRecords(country);
      plugins.set(country, createCountryPlugin(config, { hsRecords }));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return {
    get(country) {
      const code = String(country || '').trim().toUpperCase();
      const plugin = plugins.get(code);
      if (!plugin) throw new Error(`Unsupported country configuration: ${code || 'missing'}`);
      return plugin;
    },
    list() {
      return [...plugins.values()].map((plugin) => plugin.config);
    }
  };
}
