import type {Company} from './domain.ts';

export function fixedCompanyText(_key: keyof Company, _source: string): string | undefined {
  return undefined;
}
