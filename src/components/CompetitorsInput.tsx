import React, { useState } from 'react';
import { Plus, Swords, X } from 'lucide-react';
import { normalizeCompetitorsList } from '../shared/competitors.ts';

interface CompetitorsInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  label?: string;
  helperText?: string;
}

export const CompetitorsInput: React.FC<CompetitorsInputProps> = ({
  value,
  onChange,
  disabled = false,
  label = 'Competitors to Scrape & Tag',
  helperText = 'List competitor names or domains (e.g. "Razorpay | razorpay.com"). Their clientele & case-study pages are scraped during runs, and matching leads are tagged when already using a competitor.',
}) => {
  const [draftName, setDraftName] = useState('');
  const [draftDomain, setDraftDomain] = useState('');

  const normalizedList = normalizeCompetitorsList(value, 30);

  const handleAdd = () => {
    if (disabled) return;
    const name = draftName.trim();
    const domain = draftDomain.trim();
    if (!name && !domain) return;
    const combined =
      name && domain && !name.includes('|')
        ? `${name} | ${domain}`
        : name || domain;
    const next = normalizeCompetitorsList([...normalizedList, combined], 30);
    onChange(next);
    setDraftName('');
    setDraftDomain('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleAdd();
    }
  };

  const handleRemove = (idx: number) => {
    if (disabled) return;
    const next = normalizedList.filter((_, i) => i !== idx);
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5C6470]">
          <Swords className="w-3.5 h-3.5 text-[#5A189A]" />
          {label}
        </span>
        <span className="text-[11px] font-mono text-[#8A929E]">
          {normalizedList.length}/30
        </span>
      </div>

      {!disabled && (
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
          <input
            type="text"
            value={draftName}
            onChange={(e) => setDraftName(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Competitor name (e.g. Razorpay)"
            className="sm:col-span-5 px-3 py-2 text-sm border border-[#E5E7EB] rounded-md bg-white focus:outline-none focus:border-[#5A189A]"
          />
          <input
            type="text"
            value={draftDomain}
            onChange={(e) => setDraftDomain(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Competitor domain (optional, e.g. razorpay.com)"
            className="sm:col-span-5 px-3 py-2 text-sm font-mono border border-[#E5E7EB] rounded-md bg-white focus:outline-none focus:border-[#5A189A]"
          />
          <button
            type="button"
            onClick={handleAdd}
            disabled={(!draftName.trim() && !draftDomain.trim()) || normalizedList.length >= 30}
            className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 text-xs font-medium bg-[#1A1A1A] text-white rounded-md hover:bg-[#333333] disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </div>
      )}

      {normalizedList.length > 0 ? (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {normalizedList.map((entry, idx) => (
            <span
              key={entry}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-[#F7F2FC] text-[#5A189A] border border-[#5A189A]/25 rounded-md"
            >
              <span>{entry}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => handleRemove(idx)}
                  className="text-[#5A189A]/70 hover:text-[#DC2626]"
                  title={`Remove ${entry}`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      ) : (
        <div className="px-3 py-2 text-xs text-[#8A929E] bg-[#F9FAFB] border border-dashed border-[#E5E7EB] rounded-md">
          No competitors configured yet. Add competitor names or websites above to scrape their client lists and flag leads using them.
        </div>
      )}

      {helperText && (
        <p className="text-[11px] text-[#5C6470]">{helperText}</p>
      )}
    </div>
  );
};
