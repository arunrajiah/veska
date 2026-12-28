import { apiFetch } from '@/lib/api.js';
import { Globe } from 'lucide-react';
import { errorText } from '../_errors.js';
import CurrencySettings from './_currency-settings.js';
import RatesTable from './_rates-table.js';

interface CurrencyOption {
  code: string;
  name: string;
  symbol: string;
}

interface TenantSettings {
  baseCurrency: string;
  supportedCurrencies: string[];
}

interface ExchangeRate {
  id: string;
  baseCurrency: string;
  targetCurrency: string;
  rate: string | number;
  effectiveDate: string;
  source: string;
}

export default async function CurrencySettingsPage() {
  let settings: TenantSettings;
  let supported: CurrencyOption[];
  let rates: ExchangeRate[];
  try {
    const [saved, options] = await Promise.all([
      apiFetch<TenantSettings>('/api/v1/currencies/settings', ''),
      apiFetch<{ currencies: CurrencyOption[] }>('/api/v1/currencies/supported', ''),
    ]);
    settings = saved;
    supported = options.currencies;
    const stored = await apiFetch<{ rates: ExchangeRate[] }>(
      `/api/v1/currencies/rates?live=false&base=${settings.baseCurrency}`,
      '',
    );
    rates = stored.rates;
  } catch (err) {
    return (
      <div className="p-8 max-w-4xl">
        <h1 className="text-xl font-semibold text-gray-900 mb-4">Currency Settings</h1>
        <p className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {errorText(err, 'Could not load currency settings.')}
        </p>
      </div>
    );
  }

  return (
    <div className="p-8 max-w-4xl">
      {/* Header */}
      <div className="flex items-center gap-3 mb-8">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50">
          <Globe size={20} className="text-indigo-600" />
        </div>
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Currency Settings</h1>
          <p className="text-sm text-gray-500">
            Configure exchange rates for multi-currency transactions.
          </p>
        </div>
      </div>

      {/* Section 1: Base Currency & Supported Currencies */}
      <section className="mb-10">
        <h2 className="text-base font-medium text-gray-900 mb-4">
          Base &amp; Supported Currencies
        </h2>
        <div className="rounded-xl border border-gray-200 bg-white p-6">
          <CurrencySettings
            baseCurrency={settings.baseCurrency}
            supportedCurrencies={settings.supportedCurrencies}
            availableCurrencies={supported}
          />
        </div>
      </section>

      {/* Section 2: Exchange Rates */}
      <section>
        <h2 className="text-base font-medium text-gray-900 mb-4">Exchange Rates</h2>
        <div className="rounded-xl border border-gray-200 bg-white p-6">
          <RatesTable
            key={settings.baseCurrency}
            baseCurrency={settings.baseCurrency}
            supportedCurrencies={settings.supportedCurrencies}
            initialRates={rates}
          />
        </div>
      </section>
    </div>
  );
}
