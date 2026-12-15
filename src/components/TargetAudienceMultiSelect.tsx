import { Check, ChevronDown, Plus, Search, Users, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ALL_DEFAULT_TARGET_AUDIENCES,
  TARGET_AUDIENCE_GROUPS,
} from '../shared/catalog.ts';

interface TargetAudienceMultiSelectProps {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  label?: string;
  helperText?: string;
  maxItems?: number;
}

export function TargetAudienceMultiSelect({
  value,
  onChange,
  disabled = false,
  label = 'Target Audience Categories',
  helperText,
  maxItems = 20,
}: TargetAudienceMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [customInput, setCustomInput] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const selectedLowerSet = useMemo(
    () => new Set(value.map((v) => v.trim().toLowerCase())),
    [value],
  );

  const defaultLowerSet = useMemo(
    () => new Set(ALL_DEFAULT_TARGET_AUDIENCES.map((v) => v.toLowerCase())),
    [],
  );

  const customSelectedOptions = useMemo(
    () => value.filter((v) => !defaultLowerSet.has(v.trim().toLowerCase())),
    [value, defaultLowerSet],
  );

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const groups = TARGET_AUDIENCE_GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      options: q
        ? group.options.filter((opt) => opt.toLowerCase().includes(q))
        : [...group.options],
    })).filter((g) => g.options.length > 0);

    const matchingCustom = q
      ? customSelectedOptions.filter((opt) => opt.toLowerCase().includes(q))
      : customSelectedOptions;

    if (matchingCustom.length > 0) {
      groups.push({
        id: 'other',
        label: 'Scope-Specific / Custom Categories',
        options: matchingCustom,
      });
    }
    return groups;
  }, [searchQuery, customSelectedOptions]);

  const toggleOption = (option: string) => {
    if (disabled) return;
    const norm = option.trim().toLowerCase();
    if (selectedLowerSet.has(norm)) {
      onChange(value.filter((item) => item.trim().toLowerCase() !== norm));
    } else if (value.length < maxItems) {
      onChange([...value, option.trim()]);
    }
  };

  const handleAddCustom = () => {
    const clean = customInput.trim().slice(0, 80);
    if (!clean || disabled) return;
    if (!selectedLowerSet.has(clean.toLowerCase()) && value.length < maxItems) {
      onChange([...value, clean]);
    }
    setCustomInput('');
  };

  return (
    <div ref={containerRef} className="space-y-1.5 relative">
      {label && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-[#5C6470] flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-[#5A189A]" />
            {label}
          </span>
          {value.length > 0 && !disabled && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-[11px] text-[#5C6470] hover:text-[#DC2626]"
            >
              Clear ({value.length})
            </button>
          )}
        </div>
      )}

      {/* Dropdown Trigger */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`w-full px-3 py-2 text-left text-sm bg-white border rounded-md flex items-center justify-between gap-2 transition-colors disabled:bg-[#F9FAFB] disabled:cursor-not-allowed ${
          open
            ? 'border-[#5A189A] ring-2 ring-[#5A189A]/15'
            : 'border-[#E5E7EB] hover:border-[#D1D5DB]'
        }`}
      >
        <span className={`truncate ${value.length === 0 ? 'text-[#8A929E]' : 'text-[#1A1A1A]'}`}>
          {value.length === 0
            ? 'Select businesses, individuals, or other categories...'
            : value.length <= 2
              ? value.join(', ')
              : `${value.slice(0, 2).join(', ')} +${value.length - 2} more`}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-[#5C6470] shrink-0 transition-transform ${
            open ? 'rotate-180 text-[#5A189A]' : ''
          }`}
        />
      </button>

      {/* Selected Tags Strip */}
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {value.map((item) => (
            <span
              key={item}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-[#5A189A]/[0.07] text-[#431074] border border-[#5A189A]/25 rounded"
            >
              <span className="max-w-[220px] truncate">{item}</span>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => toggleOption(item)}
                  className="text-[#5A189A]/70 hover:text-[#DC2626]"
                  aria-label={`Remove ${item}`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      {helperText && <p className="text-[11px] text-[#5C6470]">{helperText}</p>}

      {/* Multi-Select Dropdown Panel */}
      {open && !disabled && (
        <div className="absolute left-0 right-0 z-30 mt-1 bg-white border border-[#D1D5DB] rounded-md shadow-lg overflow-hidden">
          {/* Filter Search */}
          <div className="p-2 border-b border-[#F0F1F4] bg-[#FAFAFC]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#8A929E] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search businesses, individuals, roles..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded focus:outline-none focus:border-[#5A189A]"
              />
            </div>
          </div>

          {/* Grouped Checkboxes */}
          <div className="max-h-60 overflow-y-auto divide-y divide-[#F0F1F4]">
            {filteredGroups.map((group) => (
              <div key={group.label} className="p-2 space-y-1">
                <div className="px-1.5 text-[10px] font-mono uppercase tracking-wide text-[#8A929E] font-semibold">
                  {group.label}
                </div>
                <div className="space-y-0.5">
                  {group.options.map((opt) => {
                    const checked = selectedLowerSet.has(opt.toLowerCase());
                    return (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => toggleOption(opt)}
                        className={`w-full px-2 py-1.5 text-left text-xs rounded flex items-center justify-between gap-2 transition-colors ${
                          checked
                            ? 'bg-[#5A189A]/[0.08] text-[#1A1A1A] font-medium'
                            : 'text-[#374151] hover:bg-[#F5F6F8]'
                        }`}
                      >
                        <span className="truncate">{opt}</span>
                        <span
                          className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                            checked
                              ? 'bg-[#5A189A] border-[#5A189A] text-white'
                              : 'border-[#D1D5DB] bg-white'
                          }`}
                        >
                          {checked && <Check className="w-3 h-3" />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}

            {filteredGroups.length === 0 && (
              <div className="p-4 text-center text-xs text-[#5C6470]">
                No preset matches &ldquo;{searchQuery}&rdquo;. Add it below as a custom category.
              </div>
            )}
          </div>

          {/* Inline Custom Category Input */}
          <div className="p-2 border-t border-[#F0F1F4] bg-[#FAFAFC] flex items-center gap-1.5">
            <input
              type="text"
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustom();
                }
              }}
              placeholder="Add custom audience category..."
              className="flex-1 px-2.5 py-1.5 text-xs bg-white border border-[#E5E7EB] rounded focus:outline-none focus:border-[#5A189A]"
            />
            <button
              type="button"
              disabled={!customInput.trim() || value.length >= maxItems}
              onClick={handleAddCustom}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#1A1A1A] text-white rounded hover:bg-[#333333] disabled:opacity-40 shrink-0"
            >
              <Plus className="w-3 h-3" />
              Add
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-2.5 py-1.5 text-xs font-medium bg-[#5A189A] text-white rounded hover:bg-[#431074] shrink-0"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
